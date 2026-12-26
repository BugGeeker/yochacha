//! 只在有所有者会话时补算。跨批次只保留小型特征，不保留密钥或解码帧。
use crate::auth::User;
use crate::http::error::{Reply, Result, Success, ok};
use crate::jobs::work;
use crate::objects;
use crate::state::App;
use axum::extract::State;
use sqlx::Row;
use std::collections::HashSet;
use yo_media::cover::{self, Analysis, Candidate, VERSION};

mod assessment;
use assessment::{Selection, assess};

pub(super) use assessment::{analyze, record};
#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct CoverStatus {
    pending: i64,
    failed: i64,
}

pub(super) async fn status(app: &App, u: &User) -> Result<CoverStatus> {
    // Until a main verifies, only the migration itself is actionable. Its
    // dependent preview work remains queued and resumes after a successful retry.
    // Keep each sparse work queue on the outer side of the SQLite join.
    // Otherwise even an empty queue can trigger a scan of every owned asset.
    let (pending,failed):(i64,i64)=sqlx::query_as("WITH tasks AS (
      SELECT phase='failed' failed FROM cover_analysis f CROSS JOIN variants v ON v.id=f.thumb CROSS JOIN assets a ON a.id=v.asset WHERE a.owner=?1 AND phase!='ready'
        AND EXISTS(SELECT 1 FROM variants m WHERE m.asset=a.id AND m.purpose='main' AND m.verified=1)
      UNION ALL SELECT r.failed FROM preview_repairs r CROSS JOIN assets a ON a.id=r.asset WHERE a.owner=?1 AND a.visible=1
        AND EXISTS(SELECT 1 FROM variants m WHERE m.asset=a.id AND m.purpose='main' AND m.verified=1)
      UNION ALL SELECT l.failed FROM legacy_media l CROSS JOIN assets a ON a.id=l.asset WHERE a.owner=?1
      UNION ALL SELECT q.failed FROM cover_queue q CROSS JOIN collections c ON c.id=q.collection WHERE c.owner=?1)
      SELECT count(*)-coalesce(sum(failed),0),coalesce(sum(failed),0) FROM tasks").bind(&u.id).fetch_one(&app.db).await?;
    Ok(CoverStatus { pending, failed })
}

#[utoipa::path(
    post,
    path = "/jobs/covers/retry",
    operation_id = "retryCovers",
    responses((status = 200, body = Success))
)]
pub(super) async fn retry(State(app): State<App>, u: User) -> Reply {
    let _gate = app.gate.lock().await;
    u.check()?;
    let mut tx = app.transaction().await?;
    sqlx::query("UPDATE cover_analysis SET phase='scan' WHERE phase='failed' AND thumb IN(SELECT v.id FROM variants v JOIN assets a ON a.id=v.asset WHERE a.owner=?)").bind(&u.id).execute(&mut *tx).await?;
    sqlx::query("UPDATE cover_queue SET failed=0 WHERE failed=1 AND collection IN(SELECT id FROM collections WHERE owner=?)").bind(&u.id).execute(&mut *tx).await?;
    sqlx::query(
        "UPDATE preview_repairs SET failed=0 WHERE asset IN(SELECT id FROM assets WHERE owner=?)",
    )
    .bind(&u.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE legacy_media SET failed=0 WHERE selected IS NOT NULL AND asset IN (SELECT id FROM assets WHERE owner=?)").bind(&u.id).execute(&mut *tx).await?;
    tx.commit().await?;
    ok()
}

#[derive(Default)]
pub(super) struct Worker {
    batch: Option<Selection>,
    retired: Vec<String>,
}

impl Worker {
    pub(super) fn reset(&mut self) {
        self.batch = None
    }
    pub(super) async fn step(&mut self, app: &App) -> Result<bool> {
        // 已退役的版本无法再获得新租约。快照持有 unlink 写锁直到对象固定。
        if let Some(i) = self
            .retired
            .iter()
            .position(|v| !app.cdn.reading(v) && !app.readers.lock().unwrap().contains_key(v))
        {
            let id = self.retired.swap_remove(i);
            if objects::discard(app, &id).await.is_err() {
                tracing::warn!("旧预览将在下次启动清理")
            }
        }
        // 队列属于账号。每轮只选一个有效会话，下一轮重新检查授权。
        let users: Vec<_> = {
            let sessions = app.sessions.read().await;
            let mut seen = HashSet::new();
            sessions
                .values()
                .filter(|u| u.step == crate::auth::Step::Ready && u.check().is_ok())
                .filter(|u| seen.insert(u.id.as_str()))
                .cloned()
                .collect()
        };
        if let Some(batch) = &self.batch {
            if let Some(u) = users.iter().find(|u| u.id == batch.owner) {
                self.advance(app, u).await?;
                return Ok(true);
            }
            self.reset()
        }
        if users.is_empty() {
            return Ok(false);
        }
        // 空队列只发一条查询。非空时用第 129 项是否存在来选择连接顺序，
        // 不缓存结果，下一轮能直接看到新提交的任务。
        let Some((covers, legacy, previews)) = sqlx::query_as::<_, (bool, bool, bool)>(
            "SELECT EXISTS(SELECT 1 FROM cover_queue LIMIT 1 OFFSET ?1),
                    EXISTS(SELECT 1 FROM legacy_media LIMIT 1 OFFSET ?1),
                    EXISTS(SELECT 1 FROM preview_repairs LIMIT 1 OFFSET ?1)
             WHERE EXISTS(SELECT 1 FROM cover_analysis WHERE phase IN ('urgent','scan','sample'))
                OR EXISTS(SELECT 1 FROM cover_queue)
                OR EXISTS(SELECT 1 FROM legacy_media)
                OR EXISTS(SELECT 1 FROM preview_repairs)",
        )
        .bind(128)
        .fetch_optional(&app.db)
        .await?
        else {
            return Ok(false);
        };
        for u in users {
            // 按阶段走索引，避免每取一项都将整库待办重新排序。
            let mut row = None;
            for phase in ["urgent", "scan", "sample"] {
                row=sqlx::query("SELECT f.phase,f.quality,f.thumb,a.id asset,a.kind,a.wrapped,v.size,v.wrapped file_key,(SELECT digest FROM integrity WHERE id=v.id) digest
                  FROM cover_analysis f JOIN variants v ON v.id=f.thumb JOIN assets a ON a.id=v.asset
                  WHERE f.phase=? AND a.owner=?
                  AND EXISTS(SELECT 1 FROM variants m WHERE m.asset=a.id AND m.purpose='main' AND m.verified=1)
                  LIMIT 1").bind(phase).bind(&u.id).fetch_optional(&app.db).await?;
                if row.is_some() {
                    break;
                }
            }
            if let Some(r) = row {
                let v = r.get::<&str, _>("thumb");
                match assess(app, &u, &r).await {
                    Ok(true) => self.retired.push(v.to_owned()),
                    Ok(false) => (),
                    Err(_) if u.check().is_ok() => {
                        let mut tx = app.transaction().await?;
                        sqlx::query("UPDATE cover_analysis SET phase='failed' WHERE thumb=?")
                            .bind(v)
                            .execute(&mut *tx)
                            .await?;
                        tx.commit().await?;
                    }
                    Err(_) => (),
                }
                pulse(app, &u);
                return Ok(true);
            }
            let join = super::queue_join(covers);
            let r = sqlx::query(sqlx::AssertSqlSafe(format!(
                "SELECT c.id,c.revision,b.asset FROM cover_queue q
                 {join} collections c ON c.id=q.collection
                 LEFT JOIN cover_choices b ON b.collection=c.id
                 WHERE c.owner=? AND c.cover IS NULL AND q.failed=0 ORDER BY q.rowid LIMIT 1"
            )))
            .bind(&u.id)
            .fetch_optional(&app.db)
            .await?;
            if let Some(r) = r {
                self.batch = Some(Selection {
                    owner: u.id.clone(),
                    collection: r.get("id"),
                    revision: r.get("revision"),
                    current: r.get("asset"),
                    position: i64::MIN,
                    items: vec![],
                });
                self.advance(app, &u).await?;
                return Ok(true);
            }
            if work::migrate_one(app, &u, &mut self.retired, legacy).await?
                || work::repair(app, &u, &mut self.retired, previews).await?
            {
                pulse(app, &u);
                return Ok(true);
            }
        }
        Ok(false)
    }
    async fn advance(&mut self, app: &App, u: &User) -> Result<()> {
        let Some(mut b) = self.batch.take() else {
            return Ok(());
        };
        match b.advance(app, u).await {
            Ok(false) => self.batch = Some(b),
            Ok(true) => pulse(app, u),
            Err(_) if u.check().is_ok() => {
                let mut tx = app.transaction().await?;
                sqlx::query("UPDATE cover_queue SET failed=1 WHERE collection=?1 AND EXISTS (SELECT 1 FROM collections WHERE id=?1 AND revision=?2 AND owner=?3)").bind(&b.collection).bind(b.revision).bind(&u.id).execute(&mut *tx).await?;
                tx.commit().await?;
                pulse(app, u)
            }
            Err(_) => (),
        }
        Ok(())
    }
}

fn pulse(app: &App, u: &User) {
    super::events::changed(app, &u.id);
}

#[tokio::test]
async fn retiring_respects_readers_and_snapshot_pins() {
    use crate::{backup, bootstrap::open_library, state::id};
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().to_path_buf();
    let objects = root.join("objects");
    let backup = backup::Control::init(root, objects.clone(), Default::default())
        .await
        .unwrap();
    let app = open_library(backup, false).await.unwrap();
    let old = id();
    let mut writer = objects::stage(&app, &old, None).await.unwrap();
    writer.push(b"old").await.unwrap();
    writer.finish().await.unwrap();
    let name = old.replace('-', "");
    let path = objects.join(&name[..3]).join(&name);
    let mut worker = Worker {
        retired: vec![old.clone()],
        ..Default::default()
    };
    app.readers.lock().unwrap().insert(old.clone(), 1);
    worker.step(&app).await.unwrap();
    assert!(path.exists());
    let hold = app.backup.unlink.write().await;
    app.readers.lock().unwrap().remove(&old);
    let mut pending = Box::pin(worker.step(&app));
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(25), &mut pending)
            .await
            .is_err()
    );
    let pinned = objects.join("snapshot");
    std::fs::hard_link(&path, &pinned).unwrap();
    drop(hold);
    pending.await.unwrap();
    assert!(!path.exists());
    assert_eq!(std::fs::read(pinned).unwrap(), b"old");
}

#[cfg(test)]
mod idle_tests;
