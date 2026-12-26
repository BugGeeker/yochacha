//! Retention is scoped to one installed library. Each transaction sees the
//! boundary and the rows it evicts in the same snapshot, even after a restart.
use crate::state::App;
use sqlx::SqlitePool;
use std::time::Duration;
use tokio::time::sleep;

pub(crate) const FILES: i64 = 50_000;
pub(crate) const IMPORTS: i64 = 500;
const BATCH: i64 = 512;

pub(super) async fn upgrading(tx: &mut sqlx::SqliteConnection) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM jobs WHERE state='done' AND history_owner IS NULL)",
    )
    .fetch_one(&mut *tx)
    .await
}

async fn backfill(db: &SqlitePool) -> sqlx::Result<bool> {
    let mut tx = db.begin().await?;
    if !upgrading(&mut tx).await? {
        return Ok(false);
    }
    sqlx::query("UPDATE jobs SET history_owner=(SELECT owner FROM assets WHERE id=jobs.asset)
        WHERE rowid IN (SELECT rowid FROM jobs WHERE state='done' AND history_owner IS NULL LIMIT ?)")
        .bind(BATCH).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(true)
}

async fn files(tx: &mut sqlx::SqliteConnection, owner: &str, cap: i64) -> sqlx::Result<bool> {
    // Start from the oldest end, skipping rows that may still get a legacy notice.
    let ids = sqlx::query_scalar::<_, String>(
        "SELECT asset FROM jobs WHERE state='done' AND history_owner=?1
         AND (updated,rowid)<=(SELECT updated,rowid FROM jobs WHERE state='done' AND history_owner=?1
             ORDER BY updated DESC,rowid DESC LIMIT 1 OFFSET ?2)
         AND NOT EXISTS(SELECT 1 FROM legacy_media l WHERE l.asset=jobs.asset)
         ORDER BY updated,rowid LIMIT ?3",
    )
    .bind(owner)
    .bind(cap)
    .bind(BATCH)
    .fetch_all(&mut *tx)
    .await?;
    if ids.is_empty() {
        return Ok(false);
    }
    // These primary keys were scoped above in this transaction. Repeating the
    // owner predicate here can make SQLite scan all done jobs for each batch.
    sqlx::query("DELETE FROM jobs WHERE asset IN (SELECT value FROM json_each(?))")
        .bind(serde_json::json!(ids).to_string())
        .execute(&mut *tx)
        .await?;
    Ok(true)
}

// Only compact a terminal manifest once its first file receipt expires. The
// original ordinal minus the position within a batch stays constant even when
// failed items are split into a retry batch. Fall back to the receipts if the
// data does not support this invariant.
async fn summarize(tx: &mut sqlx::SqliteConnection, owner: &str, cap: i64) -> sqlx::Result<bool> {
    let tasks = sqlx::query_scalar::<_, String>(concat!(
        include_str!("fnos_history.sql"),
        "
        SELECT id FROM history h
        WHERE EXISTS(SELECT 1 FROM fnos_items WHERE task=h.id AND processed=1)
          AND NOT EXISTS(SELECT 1 FROM fnos_summary WHERE task=h.id)"
    ))
    .bind(owner)
    .bind(cap)
    .bind(0)
    .fetch_all(&mut *tx)
    .await?;
    // One legacy batch with inconsistent ordinals must not block other tasks.
    for task in tasks {
        if summarize_one(tx, &task).await? {
            return Ok(true);
        }
    }
    Ok(false)
}

async fn summarize_one(tx: &mut sqlx::SqliteConnection, task: &str) -> sqlx::Result<bool> {
    let rows = sqlx::query_as::<_, (Option<String>, i64, Option<i64>, Option<i64>, i64)>(
        "SELECT a.batch,count(*),min(f.ordinal-a.position),max(f.ordinal-a.position),
          sum(f.submitted=1 AND (a.id IS NULL OR (a.visible=1 AND (f.processed=1 OR coalesce(j.state='done',0)))))
         FROM fnos_items f LEFT JOIN assets a ON a.id=f.asset LEFT JOIN jobs j ON j.asset=f.asset
         WHERE f.task=? GROUP BY a.batch",
    )
    .bind(task)
    .fetch_all(&mut *tx)
    .await?;
    let mut offsets = std::collections::BTreeMap::new();
    let mut submitted = 0;
    for (batch, n, min, max, verified) in rows {
        if min != max || n != verified {
            return Ok(false);
        }
        submitted += n;
        if let (Some(batch), Some(base)) = (batch, min) {
            offsets.insert(batch, base);
        }
    }
    // Publish before draining, so a crash never exposes partial counts.
    sqlx::query("INSERT INTO fnos_summary(task,submitted,offsets) VALUES(?,?,?)")
        .bind(task)
        .bind(submitted)
        .bind(serde_json::json!(offsets).to_string())
        .execute(&mut *tx)
        .await?;
    Ok(true)
}

async fn imports(tx: &mut sqlx::SqliteConnection, owner: &str, cap: i64) -> sqlx::Result<bool> {
    let draining = sqlx::query_as::<_, (String, bool)>(
        "SELECT id,1 FROM fnos_tasks WHERE retired=1 AND owner=?1
        UNION ALL SELECT s.task,0 FROM fnos_summary s CROSS JOIN fnos_tasks t ON t.id=s.task
          WHERE s.draining=1 AND t.owner=?1 LIMIT 1",
    )
    .bind(owner)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((id, retired)) = draining {
        for sql in [
            "DELETE FROM fnos_items WHERE rowid IN (SELECT rowid FROM fnos_items WHERE task=? LIMIT ?)",
            "DELETE FROM fnos_groups WHERE rowid IN (SELECT rowid FROM fnos_groups WHERE task=? LIMIT ?)",
        ] {
            if sqlx::query(sql)
                .bind(&id)
                .bind(BATCH)
                .execute(&mut *tx)
                .await?
                .rows_affected()
                >= BATCH as u64
            {
                return Ok(true);
            }
        }
        if !retired {
            sqlx::query("UPDATE fnos_summary SET draining=0 WHERE task=?")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            return Ok(true);
        }
        sqlx::query("DELETE FROM fnos_summary WHERE task=?")
            .bind(&id)
            .execute(&mut *tx)
            .await?;
        // imports.fnos_task and retries of the original request still need the ID.
        sqlx::query(
            "UPDATE fnos_tasks SET retired=2,error=NULL,total=0,expires=0,created=0 WHERE id=?",
        )
        .bind(id)
        .execute(&mut *tx)
        .await?;
        return Ok(true);
    }
    let ids = sqlx::query_scalar::<_, String>(concat!(
        include_str!("fnos_history.sql"),
        "SELECT id FROM history"
    ))
    .bind(owner)
    .bind(64_i64)
    .bind(cap)
    .fetch_all(&mut *tx)
    .await?;
    if ids.is_empty() {
        return summarize(tx, owner, cap).await;
    }
    sqlx::query("UPDATE fnos_tasks SET retired=1 WHERE id IN (SELECT value FROM json_each(?))")
        .bind(serde_json::json!(ids).to_string())
        .execute(&mut *tx)
        .await?;
    Ok(true)
}

async fn cycle(app: &App, changed: Option<Vec<String>>) -> sqlx::Result<bool> {
    loop {
        {
            let Ok(_access) = app.backup.access.try_read() else {
                return Ok(false);
            };
            if app.backup.paused() || app.db.is_closed() {
                return Ok(false);
            }
            let _write = app.write_lock.lock().await;
            if !backfill(&app.db).await? {
                break;
            }
        }
        sleep(Duration::from_millis(30)).await;
    }
    let owners = match changed {
        Some(owners) => owners,
        None => {
            sqlx::query_scalar::<_, String>("SELECT id FROM users")
                .fetch_all(&app.db)
                .await?
        }
    };
    for fnos in [false, true] {
        let mut queue = std::collections::VecDeque::from(owners.clone());
        while let Some(owner) = queue.pop_front() {
            {
                let Ok(_access) = app.backup.access.try_read() else {
                    return Ok(false);
                };
                if app.backup.paused() || app.db.is_closed() {
                    return Ok(false);
                }
                let _write = app.write_lock.lock().await;
                let mut tx = app.db.begin().await?;
                let more = if fnos {
                    imports(&mut tx, &owner, IMPORTS).await?
                } else {
                    files(&mut tx, &owner, FILES).await?
                };
                tx.commit().await?;
                if !more {
                    continue;
                }
                // The read path already enforces the cap. Avoid invalidating the
                // live queue for every physical deletion during a large upgrade.
                queue.push_back(owner);
            }
            sleep(Duration::from_millis(50)).await;
        }
    }
    Ok(true)
}

pub(crate) async fn run(app: App) {
    // Both completion paths already bump the per-user event revision. Coalesce
    // bursts, with a full pass on install and periodically for missed events.
    let mut seen = std::collections::HashMap::new();
    let mut round = 0;
    while !app.db.is_closed() {
        let revisions = app.cover_events.lock().unwrap().clone();
        let changed = (round != 0).then(|| {
            revisions
                .iter()
                .filter(|(id, rev)| seen.get(*id) != Some(*rev))
                .map(|(id, _)| id.clone())
                .collect()
        });
        let wait = match cycle(&app, changed).await {
            Ok(true) => {
                seen = revisions;
                round = (round + 1) % 10;
                60
            }
            Ok(false) => 5,
            Err(e) => {
                tracing::warn!(error=%e,"历史记录清理暂缓");
                5
            }
        };
        sleep(Duration::from_secs(wait)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrations::{migrate, migrate_to};

    #[tokio::test]
    async fn inconsistent_manifest_does_not_block_other_summaries() -> sqlx::Result<()> {
        let db = SqlitePool::connect("sqlite::memory:").await?;
        let mut tx = db.begin().await?;
        migrate(&mut tx).await.unwrap();
        sqlx::raw_sql("INSERT INTO users(id,username,hash,admin,first_login) VALUES('u','u','',1,0);
            INSERT INTO fnos_tasks(id,owner,request,created,expires,state,total)
            VALUES('bad','u','x',2,0,'done',3),('good','u','y',1,0,'done',1);
            INSERT INTO imports(id,owner,request,created,state,fnos_task)
            VALUES('b','u','a',0,'committed','bad'),('g','u','b',0,'committed','good');
            INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created,visible)
            VALUES('a','u','b','','','image','',0,0,1),('b','u','b','','','image','',1,0,1),('c','u','g','','','image','',0,0,1);
            INSERT INTO fnos_items(asset,task,ordinal,root,path,stamp,submitted,processed)
            VALUES('a','bad',0,'','','',1,1),('b','bad',2,'','','',1,1),('c','good',0,'','','',1,0);
            INSERT INTO jobs(asset,state,updated) VALUES('c','done',1);
            DELETE FROM assets WHERE id='c';").execute(&mut *tx).await?;
        assert!(imports(&mut tx, "u", IMPORTS).await?);
        assert!(imports(&mut tx, "u", IMPORTS).await?);
        assert!(!imports(&mut tx, "u", IMPORTS).await?);
        assert_eq!(
            sqlx::query_scalar::<_, String>(
                "SELECT task FROM fnos_summary WHERE submitted=1 AND draining=0"
            )
            .fetch_all(&mut *tx)
            .await?,
            ["good"]
        );
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT task FROM fnos_items")
                .fetch_all(&mut *tx)
                .await?,
            ["bad", "bad"]
        );
        Ok(())
    }

    #[tokio::test]
    async fn upgrade_and_resume_independent_caps() -> sqlx::Result<()> {
        let db = SqlitePool::connect("sqlite::memory:").await?;
        let mut tx = db.begin().await?;
        migrate_to(&mut tx, 29).await.unwrap();
        sqlx::raw_sql("INSERT INTO users(id,username,hash,admin,first_login) VALUES('u','u','',1,0),('v','v','',0,0);
            INSERT INTO fnos_tasks VALUES('live','u','x',0,0,'cancelled',2,NULL),('old','u','y',1,0,'done',1,NULL),('new','u','z',2,0,'done',1,NULL);
            INSERT INTO imports(id,owner,request,created,state,fnos_task) VALUES('b','u','a',0,'committed','live'),('c','u','b',0,'committed','old'),('d','v','c',0,'committed',NULL);
            INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created,visible)
            VALUES('a','u','b','','','image','',0,0,1),('w','u','b','','','image','',1,0,0),('z','u','c','','','image','',0,0,1),('v','v','d','','','image','',0,0,1);
            INSERT INTO fnos_items(asset,task,ordinal,root,path,stamp,submitted) VALUES('a','live',0,'','','',1),('w','live',1,'','','',1),('z','old',0,'','','',1);
            INSERT INTO jobs(asset,state,updated) VALUES('a','done',1),('w','failed',1),('z','done',1),('v','done',0);")
            .execute(&mut *tx).await?;
        migrate(&mut tx).await.unwrap();
        tx.commit().await?;
        assert!(backfill(&db).await?);
        assert!(!backfill(&db).await?);
        let mut tx = db.begin().await?;
        assert!(files(&mut tx, "u", 1).await?);
        assert!(!files(&mut tx, "u", 1).await?);
        assert!(imports(&mut tx, "u", 1).await?);
        tx.commit().await?;
        let mut tx = db.begin().await?;
        assert!(imports(&mut tx, "u", 1).await?);
        assert!(!imports(&mut tx, "u", 1).await?);
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT asset FROM jobs ORDER BY asset")
                .fetch_all(&mut *tx)
                .await?,
            ["v", "w", "z"]
        );
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT asset FROM fnos_items WHERE processed")
                .fetch_all(&mut *tx)
                .await?,
            ["a"]
        );
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT id FROM fnos_tasks WHERE retired=2")
                .fetch_all(&mut *tx)
                .await?,
            ["old"]
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM assets")
                .fetch_one(&mut *tx)
                .await?,
            4
        );
        sqlx::query("UPDATE jobs SET state='done',updated=2 WHERE asset='w'")
            .execute(&mut *tx)
            .await?;
        assert!(files(&mut tx, "u", 1).await?);
        assert!(imports(&mut tx, "u", 1).await?);
        assert!(
            sqlx::query("PRAGMA foreign_key_check")
                .fetch_all(&mut *tx)
                .await?
                .is_empty()
        );
        Ok(())
    }
}
