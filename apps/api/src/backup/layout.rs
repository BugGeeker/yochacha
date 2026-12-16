//! Physical layout is local to a generation. Never export its cursor in a YCB1 archive.
use super::{Control, restore};
use crate::http::error::Result;
use crate::state::{App, now};
use std::time::{Duration, Instant};
use tokio::time::sleep;
use yo_storage::{Migration, Store};

const IDLE: Duration = Duration::from_millis(150);
const BUSY: Duration = Duration::from_millis(500);
const RETRY: Duration = Duration::from_secs(60);

// Capture the task IDs and prevent their expiry before accepting new requests.
// Only process startup needs this. Newly restored generations are already sharded.
pub(crate) async fn prepare(app: App) -> Result<impl Future<Output = ()> + Send> {
    let c = &app.backup;
    let tasks = sqlx::query_scalar::<_, String>(
        "SELECT id FROM tasks WHERE library=? AND kind IN ('server','stream','browser')",
    )
    .bind(&c.generation)
    .fetch_all(&c.db)
    .await?;
    let lease = c.leases.clone().read_owned().await;
    Ok(async move {
        if !tasks.is_empty()
            && let Err(e) = restore::snapshots(&app.backup, tasks.into_iter().collect()).await
        {
            tracing::warn!(error = e.1, "清理遗留快照失败");
        }
        drop(lease);
        while !app.db.is_closed() {
            let wait = match step(&app).await {
                Ok(None) => return,
                Ok(Some(wait)) => wait,
                Err(e) => {
                    tracing::warn!(error = e.1, "媒体布局迁移暂缓，稍后自动重试");
                    RETRY
                }
            };
            sleep(wait).await;
        }
    })
}

pub(super) async fn mark_new(c: &Control) -> Result<()> {
    sqlx::query("INSERT INTO media_layout_v1(library,scanned) VALUES(?,1)")
        .bind(&c.generation)
        .execute(&c.db)
        .await?;
    Ok(())
}

// Hold access across each bounded batch so reset/restore can never switch under us.
// Only contend for unlink if free. Backups and deletes take priority between batches.
async fn step(app: &App) -> Result<Option<Duration>> {
    #[cfg(windows)]
    let Some(_batch) = crate::bootstrap::desktop::batch() else {
        return Ok(Some(BUSY));
    };
    let c = &app.backup;
    let Ok(_access) = c.access.try_read() else {
        return Ok(Some(BUSY));
    };
    if app.db.is_closed() {
        return Ok(None);
    }
    if c.paused() || c.operation.try_lock().is_err() {
        return Ok(Some(BUSY));
    }
    let (cursor, scanned) = sqlx::query_as::<_, (String, bool)>(
        "SELECT cursor,scanned FROM media_layout_v1 WHERE library=?",
    )
    .bind(&c.generation)
    .fetch_optional(&c.db)
    .await?
    .unwrap_or_default();
    let Ok(_unlink) = c.unlink.try_write() else {
        return Ok(Some(BUSY));
    };
    let busy = app.media_activity.take_io() || !app.readers.lock().unwrap().is_empty();
    let limit = if busy { 8i64 } else { 64 };
    let pause = if busy { BUSY } else { IDLE };
    let started = Instant::now();
    if scanned {
        return Ok(retry(app)
            .await?
            .map(|wait| wait.max(pause).max(started.elapsed() * 2)));
    }
    let entries = sqlx::query_as::<_, (String, i64, bool)>(
        "SELECT id,size,wrapped IS NOT NULL FROM variants WHERE id>? ORDER BY id LIMIT ?",
    )
    .bind(&cursor)
    .bind(limit)
    .fetch_all(&app.db)
    .await?;
    let mut last = &cursor;
    let mut failed = vec![];
    let mut batch = app.store.migration();
    for (id, size, encrypted) in &entries {
        match relocate(&mut batch, id, *size, *encrypted).await {
            Ok(true) => (),
            Ok(false) => failed.push(id),
            Err(e) => {
                batch.sync().await?;
                return Err(e);
            }
        }
        last = id;
        if started.elapsed() >= Duration::from_millis(50) || c.paused() {
            break;
        }
    }
    batch.sync().await?;
    drop(_unlink);
    // A crash before commit replays the same IDs. Outstanding exceptions and the
    // checkpoint are atomic, so one damaged object cannot stall the rest of the library.
    let done = entries.is_empty();
    let mut tx = c.db.begin().await?;
    sqlx::query(
        "INSERT INTO media_layout_v1(library,cursor,scanned) VALUES(?,?,?)
        ON CONFLICT(library) DO UPDATE SET cursor=excluded.cursor, scanned=excluded.scanned",
    )
    .bind(&c.generation)
    .bind(last)
    .bind(done)
    .execute(&mut *tx)
    .await?;
    for id in failed {
        sqlx::query(
            "INSERT OR IGNORE INTO media_layout_retry(library,id,after_time) VALUES(?,?,?)",
        )
        .bind(&c.generation)
        .bind(id)
        .bind(now() + 60)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    if done {
        tracing::info!(generation=%c.generation,"媒体布局扫描完成");
    } else if cursor.is_empty() || cursor.get(..1) != last.get(..1) {
        tracing::info!(generation=%c.generation,cursor=%last,"正在分批迁移媒体布局");
    }
    Ok(Some(pause.max(started.elapsed() * 2)))
}

// Unsupported no-replace renames or a full volume may affect every remaining
// object. Pause at the checkpoint instead of logging and queuing millions of IDs.
fn volume_error(error: &yo_storage::Error) -> bool {
    use std::io::ErrorKind;
    matches!(error, yo_storage::Error::Io(e) if matches!(e.kind(),
        ErrorKind::StorageFull | ErrorKind::QuotaExceeded | ErrorKind::ReadOnlyFilesystem
        | ErrorKind::Unsupported | ErrorKind::InvalidInput
    ))
}

async fn relocate(batch: &mut Migration<'_>, id: &str, size: i64, encrypted: bool) -> Result<bool> {
    let result = async {
        let bytes = Store::encoded_len(size.try_into().unwrap_or(0), encrypted)?;
        batch.relocate(id, bytes).await
    }
    .await;
    if let Err(error) = result {
        tracing::warn!(%id,?error,"媒体布局迁移未完成，保留原文件并重试");
        if volume_error(&error) {
            return Err(error.into());
        }
        return Ok(false);
    }
    Ok(true)
}

// Only revisit individual failures, including after a restart. An object may
// have been retired while waiting, so never act on an old inventory here.
async fn retry(app: &App) -> Result<Option<Duration>> {
    let c = &app.backup;
    let Some((id, after)) = sqlx::query_as::<_, (String, i64)>(
        "SELECT id,after_time FROM media_layout_retry WHERE library=? ORDER BY after_time LIMIT 1",
    )
    .bind(&c.generation)
    .fetch_optional(&c.db)
    .await?
    else {
        return Ok(None);
    };
    if after > now() {
        return Ok(Some(RETRY));
    }
    let entry = sqlx::query_as::<_, (i64, bool)>(
        "SELECT size,wrapped IS NOT NULL FROM variants WHERE id=?",
    )
    .bind(&id)
    .fetch_optional(&app.db)
    .await?;
    let mut batch = app.store.migration();
    if let Some((size, encrypted)) = entry
        && !relocate(&mut batch, &id, size, encrypted).await?
    {
        sqlx::query("UPDATE media_layout_retry SET after_time=? WHERE library=? AND id=?")
            .bind(now() + 3600)
            .bind(&c.generation)
            .bind(&id)
            .execute(&c.db)
            .await?;
    } else {
        batch.sync().await?;
        sqlx::query("DELETE FROM media_layout_retry WHERE library=? AND id=?")
            .bind(&c.generation)
            .bind(&id)
            .execute(&c.db)
            .await?;
    }
    Ok(Some(IDLE))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bootstrap::open_library;
    use std::fs;

    #[test]
    fn volume_failures_back_off_but_individual_conflicts_do_not() {
        use std::io::ErrorKind;
        for kind in [
            ErrorKind::StorageFull,
            ErrorKind::Unsupported,
            ErrorKind::ReadOnlyFilesystem,
        ] {
            assert!(volume_error(&yo_storage::Error::Io(kind.into())));
        }
        for kind in [
            ErrorKind::AlreadyExists,
            ErrorKind::NotFound,
            ErrorKind::InvalidData,
        ] {
            assert!(!volume_error(&yo_storage::Error::Io(kind.into())));
        }
        assert!(!volume_error(&yo_storage::Error::Invalid));
    }

    async fn reopen(root: &std::path::Path) -> App {
        let c = Control::init(root.to_owned(), root.join("objects"), Default::default())
            .await
            .unwrap();
        open_library(c, false).await.unwrap()
    }

    #[tokio::test]
    async fn locks_backoff_and_durable_exceptions_survive_resume() {
        let tmp = tempfile::tempdir().unwrap();
        let app = reopen(tmp.path()).await;
        let c = &app.backup;
        let media = c.media();
        sqlx::raw_sql(
            "
            INSERT INTO users(id,username,hash,admin,first_login) VALUES('u','owner','',1,0);
            INSERT INTO imports(id,owner,request,created) VALUES('b','u','r',0);
            INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created)
            VALUES('a','u','b','a','a','image','',0,0);
        ",
        )
        .execute(&app.db)
        .await
        .unwrap();
        let mut files = vec![];
        for i in 0..12 {
            let id = format!("abc00000-0000-4000-8000-{i:012}");
            sqlx::query(
                "INSERT INTO variants(id,asset,purpose,mime,size) VALUES(?,'a',?,'image/png',3)",
            )
            .bind(&id)
            .bind(i.to_string())
            .execute(&app.db)
            .await
            .unwrap();
            let name = id.replace('-', "");
            let old = media.join(&name);
            let new = media.join("abc").join(name);
            if i != 1 {
                fs::write(&old, b"old").unwrap();
            }
            files.push((old, new));
        }
        fs::create_dir(media.join("abc")).unwrap();
        fs::write(&files[0].1, b"new").unwrap();
        let snapshot = c.operation.lock().await;
        assert_eq!(step(&app).await.unwrap(), Some(BUSY));
        drop(snapshot);
        let delete = c.unlink.read().await;
        assert_eq!(step(&app).await.unwrap(), Some(BUSY));
        drop(delete);
        let switch = c.access.write().await;
        assert_eq!(step(&app).await.unwrap(), Some(BUSY));
        drop(switch);
        assert!(files[2].0.exists());
        app.media_activity.record(1);
        assert!(step(&app).await.unwrap().unwrap() >= BUSY);
        assert!(files[8].0.exists());
        app.db.close().await;
        c.db.close().await;
        let app = reopen(tmp.path()).await;
        let c = &app.backup;
        for _ in 0..15 {
            if step(&app).await.unwrap() == Some(RETRY) {
                break;
            }
        }
        assert!(
            files[2..]
                .iter()
                .all(|(old, new)| !old.exists() && new.exists())
        );
        assert_eq!(fs::read(&files[0].0).unwrap(), b"old");
        assert_eq!(fs::read(&files[0].1).unwrap(), b"new");
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM media_layout_retry")
                .fetch_one(&c.db)
                .await
                .unwrap(),
            2
        );
        // An operator has resolved a collision. The missing object was deleted in the meantime.
        fs::remove_file(&files[0].1).unwrap();
        sqlx::query("DELETE FROM variants WHERE purpose='1'")
            .execute(&app.db)
            .await
            .unwrap();
        fs::write(&files[1].0, b"unrelated").unwrap();
        sqlx::query("UPDATE media_layout_retry SET after_time=0")
            .execute(&c.db)
            .await
            .unwrap();
        for _ in 0..2 {
            step(&app).await.unwrap();
        }
        assert_eq!(step(&app).await.unwrap(), None);
        assert_eq!(fs::read(&files[0].1).unwrap(), b"old");
        assert_eq!(fs::read(&files[1].0).unwrap(), b"unrelated");
    }
}
