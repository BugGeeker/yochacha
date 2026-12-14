//! 只在有所有者会话时补算。跨批次只保留小型特征，不保留密钥或解码帧。
use crate::auth::User;
use crate::http::error::{Reply, Result, Success, ok};
use crate::jobs::work;
use crate::objects;
use crate::state::App;
use axum::extract::State;
use sqlx::Row;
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
    let (pending,failed):(i64,i64)=sqlx::query_as("WITH tasks AS (
      SELECT phase='failed' failed FROM cover_analysis f JOIN variants v ON v.id=f.thumb JOIN assets a ON a.id=v.asset WHERE a.owner=?1 AND phase!='ready'
      UNION ALL SELECT q.failed FROM cover_queue q JOIN collections c ON c.id=q.collection WHERE c.owner=?1)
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
    tx.commit().await?;
    ok()
}

#[derive(Default)]
pub(super) struct Worker {
    batch: Option<Selection>,
    retired: Vec<String>,
    jpeg_cursor: std::collections::HashMap<String, i64>,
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
            .position(|v| !app.readers.lock().unwrap().contains_key(v))
        {
            let id = self.retired.swap_remove(i);
            if objects::discard(app, &id).await.is_err() {
                tracing::warn!("旧预览将在下次启动清理")
            }
        }
        let users: Vec<_> = app
            .sessions
            .read()
            .await
            .values()
            .filter(|u| u.step == crate::auth::Step::Ready && u.check().is_ok())
            .cloned()
            .collect();
        if let Some(batch) = &self.batch {
            if let Some(u) = users.iter().find(|u| u.id == batch.owner) {
                self.advance(app, u).await?;
                return Ok(true);
            }
            self.reset()
        }
        self.jpeg_cursor
            .retain(|owner, _| users.iter().any(|u| u.id == *owner));
        for u in users {
            // 按阶段走索引，避免每取一项都将整库待办重新排序。
            let mut row = None;
            for phase in ["urgent", "scan", "sample"] {
                row=sqlx::query("SELECT f.phase,f.quality,f.thumb,a.id asset,a.kind,a.wrapped,v.size,v.wrapped file_key,(SELECT digest FROM integrity WHERE id=v.id) digest
                  FROM cover_analysis f JOIN variants v ON v.id=f.thumb JOIN assets a ON a.id=v.asset
                  WHERE f.phase=? AND a.owner=? LIMIT 1").bind(phase).bind(&u.id).fetch_optional(&app.db).await?;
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
                        sqlx::query("UPDATE cover_analysis SET phase='failed' WHERE thumb=?")
                            .bind(v)
                            .execute(&app.db)
                            .await?;
                    }
                    Err(_) => (),
                }
                pulse(app, &u);
                return Ok(true);
            }
            let r=sqlx::query("SELECT c.id,c.revision,b.asset FROM cover_queue q JOIN collections c ON c.id=q.collection LEFT JOIN cover_choices b ON b.collection=c.id WHERE c.owner=? AND c.cover IS NULL AND q.failed=0 ORDER BY q.rowid LIMIT 1").bind(&u.id).fetch_optional(&app.db).await?;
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
            // 每次解锁按行序扫描一次。只补已完成且缺少阅读副本的旧 JPEG。
            let last = self.jpeg_cursor.get(&u.id).copied().unwrap_or(0);
            if last == i64::MAX {
                continue;
            }
            let next = sqlx::query("SELECT a.rowid cursor,a.id asset,a.wrapped,v.id,v.size,v.wrapped file_key,t.id thumb,t.size thumb_size
                FROM assets a JOIN jobs j ON j.asset=a.id AND j.state='done'
                JOIN variants v ON v.asset=a.id AND v.purpose='original'
                JOIN variants t ON t.asset=a.id AND t.purpose='thumb' AND t.verified=1
                WHERE a.owner=? AND a.rowid>? AND a.visible=1 AND v.mime='image/jpeg' AND v.size>=?
                AND NOT EXISTS(SELECT 1 FROM variants WHERE asset=a.id AND purpose='reading')
                ORDER BY a.rowid LIMIT 1").bind(&u.id).bind(last).bind(yo_media::LARGE_JPEG as i64).fetch_optional(&app.db).await?;
            let Some(r) = next else {
                self.jpeg_cursor.insert(u.id.clone(), i64::MAX);
                continue;
            };
            match work::backfill_jpeg(app, &u, &r).await {
                Ok(true) => self.retired.push(r.get("thumb")),
                Ok(false) => (),
                Err(_) if u.check().is_err() => return Ok(false),
                Err(_) => tracing::warn!("阅读版补算失败，保留原件，下次解锁重试"),
            }
            self.jpeg_cursor.insert(u.id.clone(), r.get("cursor"));
            pulse(app, &u);
            return Ok(true);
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
                sqlx::query("UPDATE cover_queue SET failed=1 WHERE collection=?1 AND EXISTS (SELECT 1 FROM collections WHERE id=?1 AND revision=?2 AND owner=?3)").bind(&b.collection).bind(b.revision).bind(&u.id).execute(&app.db).await?;
                pulse(app, u)
            }
            Err(_) => (),
        }
        Ok(())
    }
}

fn pulse(app: &App, u: &User) {
    *app.cover_events
        .lock()
        .unwrap()
        .entry(u.id.clone())
        .or_default() += 1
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
    let path = objects.join(uuid::Uuid::parse_str(&old).unwrap().simple().to_string());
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
