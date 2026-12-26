mod browse;
mod image;
mod input;
mod paths;
mod progress;
mod tasks;
mod worker;
use crate::{
    auth::User,
    http::error::{Reply, Result, Success, denied, expired, missing, ok},
    state::{App, now},
};
use axum::{
    Json,
    extract::{Path, State},
};
use serde::Deserialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};

pub(crate) fn enabled() -> bool {
    cfg!(unix)
        && std::env::var("YOCHACHA_FPK").as_deref() == Ok("1")
        && std::env::var_os("TRIM_APPDEST").is_some()
}
pub(crate) const MEDIA_RESERVE: u64 = 512 << 20;

// Source bytes are an estimate. Transcodes, previews and concurrent jobs
// can still change the cost, so the object writer checks each block too.
fn check_space(app: &App, bytes: u64) -> Result<()> {
    if crate::backup::free(&app.backup.media())? < bytes.saturating_add(MEDIA_RESERVE)
        || crate::backup::free(&app.backup.data())? < 128 << 20
    {
        return Err(crate::http::error::FULL);
    }
    Ok(())
}

pub(crate) struct Runtime {
    scans: Mutex<HashMap<String, Arc<browse::Scan>>>,
    tokens: Mutex<HashMap<String, CancellationToken>>,
    running: Mutex<HashMap<String, Running>>,
    // A full or locked database may reject the final state update itself.
    unsaved: Mutex<HashMap<String, &'static str>>,
    active_inputs: Mutex<HashMap<String, String>>,
    scanning: Semaphore,
    copying: Semaphore,
    reads: Arc<tokio::sync::RwLock<()>>,
}
struct Running {
    cancel: CancellationToken,
    finished: CancellationToken,
}
impl Default for Runtime {
    fn default() -> Self {
        Self {
            running: Default::default(),
            unsaved: Default::default(),
            scans: Default::default(),
            tokens: Default::default(),
            active_inputs: Default::default(),
            scanning: Semaphore::new(2),
            copying: Semaphore::new(2),
            reads: Default::default(),
        }
    }
}
impl Runtime {
    pub(crate) fn active_tasks(&self) -> Vec<String> {
        self.running.lock().unwrap().keys().cloned().collect()
    }
    pub(crate) fn active_inputs(&self, owner: &str) -> Vec<String> {
        self.active_inputs
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, uid)| *uid == owner)
            .map(|(a, _)| a.clone())
            .collect()
    }
    pub(crate) fn reap(&self) {
        let time = now();
        self.scans.lock().unwrap().retain(|_, s| s.expires > time);
    }
    fn token(&self, owner: &str) -> CancellationToken {
        self.tokens
            .lock()
            .unwrap()
            .entry(owner.into())
            .or_default()
            .clone()
    }
    pub(crate) async fn cancel_task(&self, task: &str) {
        if let Some(t) = self.running.lock().unwrap().get(task) {
            t.cancel.cancel()
        }
        drop(self.reads.write().await);
    }
    pub(crate) async fn stop(&self, owner: &str) {
        if let Some(t) = self.tokens.lock().unwrap().remove(owner) {
            t.cancel()
        }
        self.scans.lock().unwrap().retain(|_, s| s.owner != owner);
        // The blocking pool can still own an in-flight read after cancellation.
        // Wait for its descriptor operation before acknowledging revocation.
        drop(self.reads.write().await);
    }
}
struct Active<'a>(&'a App, &'a str);
impl<'a> Active<'a> {
    fn new(app: &'a App, asset: &'a str, owner: &str) -> Self {
        app.fnos
            .active_inputs
            .lock()
            .unwrap()
            .insert(asset.into(), owner.into());
        Self(app, asset)
    }
}
impl Drop for Active<'_> {
    fn drop(&mut self) {
        self.0.fnos.active_inputs.lock().unwrap().remove(self.1);
    }
}

pub(super) struct Permit {
    pub owner: String,
    pub task: String,
    pub encrypted: bool,
    pub cancel: CancellationToken,
    pub keys: HashMap<String, Option<yo_crypto::Key>>,
    end: i64,
    deadline: tokio::time::Instant,
    epoch: i64,
}
impl Permit {
    // Waiting for resources must not pin the backup read lock during a restore.
    async fn wait<T>(&self, app: &App, work: impl Future<Output = T>) -> Result<T> {
        let value = tokio::select! {
            biased;
            _ = self.cancel.cancelled() => return Err(expired()),
            _ = app.backup.wait_for_pause() => return Err(crate::http::error::conflict("恢复期间暂停上传")),
            value = work => value,
        };
        self.check()?;
        if app.backup.paused() {
            return Err(crate::http::error::conflict("恢复期间暂停上传"));
        }
        Ok(value)
    }
    pub async fn check_roots<'a>(&self, used: impl IntoIterator<Item = &'a str>) -> Result<()> {
        let roots = paths::roots(&self.owner, self.epoch).await?;
        if used.into_iter().any(|root| !roots.contains_key(root)) {
            return Err(crate::http::error::conflict(
                "请在 fnOS 应用设置中添加允许访问的路径",
            ));
        }
        self.check()
    }
    pub fn check(&self) -> Result<()> {
        if self.cancel.is_cancelled()
            || now() >= self.end
            || tokio::time::Instant::now() >= self.deadline
        {
            return Err(expired());
        }
        Ok(())
    }
}
// Directory listing and explicit retry inspect filesystem metadata before
// a task Permit exists. Bind the read to the same generation as the request.
async fn metadata_guard(
    app: &App,
    u: &User,
    epoch: i64,
) -> Result<tokio::sync::OwnedRwLockReadGuard<()>> {
    let _gate = app.gate.lock().await;
    if access(app, u).await? != epoch {
        return Err(denied());
    }
    Ok(app.fnos.reads.clone().read_owned().await)
}

async fn access(app: &App, u: &User) -> Result<i64> {
    if !enabled() {
        return Err(missing());
    }
    u.check()?;
    sqlx::query_scalar("SELECT fnos_epoch FROM users WHERE id=? AND (admin=1 OR fnos_import=1)")
        .bind(&u.id)
        .fetch_optional(&app.db)
        .await?
        .ok_or_else(denied)
}

#[derive(Deserialize, ToSchema)]
struct FnosPermission {
    username: String,
    enabled: bool,
}
#[utoipa::path(put,path="/admin/users/{id}/fnos-import",operation_id="setFnosPermission",params(("id"=String,Path)),request_body=FnosPermission,responses((status=200,body=Success)))]
async fn permission(
    State(app): State<App>,
    u: User,
    Path(id): Path<String>,
    Json(req): Json<FnosPermission>,
) -> Reply {
    u.admin()?;
    if !enabled() {
        return Err(missing());
    }
    let gate = app.gate.lock().await;
    u.check()?;
    let mut tx = crate::auth::member_tx(&app, &id, &req.username).await?;
    sqlx::query(
        "UPDATE users SET fnos_import=?1, fnos_epoch=fnos_epoch+1 WHERE id=?2 AND fnos_import!=?1",
    )
    .bind(req.enabled)
    .bind(&id)
    .execute(&mut *tx)
    .await?;
    let mut objects = vec![];
    if !req.enabled {
        app.fnos.stop(&id).await;
        objects = cleanup(&mut tx, &id, None).await?;
    }
    tx.commit().await?;
    crate::jobs::changed(&app, &id);
    drop(gate);
    crate::objects::discard_many(&app, &objects).await;
    ok()
}

// The same gate serializes the permission update and the final batch commit.
// Never infer that a committed item is disposable just because it is not yet visible.
pub(crate) async fn cleanup(
    tx: &mut sqlx::SqliteConnection,
    owner: &str,
    task: Option<&str>,
) -> Result<Vec<String>> {
    let objects=sqlx::query_scalar::<_,String>("INSERT OR IGNORE INTO staging SELECT v.id FROM variants v JOIN assets a ON a.id=v.asset JOIN imports i ON i.id=a.batch WHERE i.owner=?1 AND a.owner=?1 AND i.state='open' AND i.fnos_task IS NOT NULL AND (?2 IS NULL OR i.fnos_task=?2) RETURNING id").bind(owner).bind(task).fetch_all(&mut *tx).await?;
    for stmt in [
        "DELETE FROM assets WHERE owner=?1 AND batch IN (SELECT id FROM imports WHERE owner=?1 AND state='open' AND fnos_task IS NOT NULL AND (?2 IS NULL OR fnos_task=?2))",
        "DELETE FROM imports WHERE owner=?1 AND state='open' AND fnos_task IS NOT NULL AND (?2 IS NULL OR fnos_task=?2)",
        "DELETE FROM fnos_items WHERE submitted=0 AND task IN (SELECT id FROM fnos_tasks WHERE owner=?1 AND (?2 IS NULL OR id=?2))",
        "UPDATE fnos_tasks SET state='cancelled',error=NULL WHERE owner=?1 AND state!='done' AND (?2 IS NULL OR id=?2)",
    ] {
        sqlx::query(stmt)
            .bind(owner)
            .bind(task)
            .execute(&mut *tx)
            .await?;
    }
    Ok(objects)
}

pub(super) async fn split_failed(
    tx: &mut sqlx::SqliteConnection,
    task: &str,
    batch: &str,
) -> Result<()> {
    let failed:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets a JOIN fnos_items f ON f.asset=a.id WHERE a.batch=? AND f.task=? AND reason IS NOT NULL)").bind(batch).bind(task).fetch_one(&mut *tx).await?;
    if failed {
        // Move only unfilled placeholders to a retry batch. Keep their original keys,
        // destination, and preference revision. Local upload completeness stays strict.
        let new = crate::state::id();
        sqlx::query("INSERT INTO imports(id,owner,request,created,processing,revision,fnos_task,title) SELECT ?1,owner,?1,created,processing,revision,fnos_task,title FROM imports WHERE id=?2 AND fnos_task=?3").bind(&new).bind(batch).bind(task).execute(&mut *tx).await?;
        sqlx::query("UPDATE assets SET batch=? WHERE batch=? AND original_size IS NULL AND id IN (SELECT asset FROM fnos_items WHERE task=? AND reason IS NOT NULL)").bind(&new).bind(batch).bind(task).execute(&mut *tx).await?;
    }
    Ok(())
}
pub(super) async fn restore_order(
    tx: &mut sqlx::SqliteConnection,
    task: &str,
    asset: &str,
    cid: &str,
) -> Result<()> {
    let row: Option<i64> =
        sqlx::query_scalar("SELECT ordinal FROM fnos_items WHERE asset=? AND task=? AND retried=1")
            .bind(asset)
            .bind(task)
            .fetch_optional(&mut *tx)
            .await?;
    let Some(ordinal) = row else { return Ok(()) };
    let next:Option<i64>=sqlx::query_scalar("SELECT i.original_position FROM fnos_items f JOIN collection_items i ON i.asset=f.asset WHERE f.task=? AND f.ordinal>? AND i.collection=? ORDER BY f.ordinal LIMIT 1").bind(task).bind(ordinal).bind(cid).fetch_optional(&mut *tx).await?;
    if let Some(pos) = next {
        sqlx::query("UPDATE collection_items SET original_position=CASE WHEN asset=? THEN ? ELSE original_position+1 END WHERE collection=? AND original_position>=?").bind(asset).bind(pos).bind(cid).bind(pos).execute(&mut *tx).await?;
    }
    Ok(())
}
pub(super) fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .routes(routes!(permission))
        .routes(routes!(browse::roots))
        .routes(routes!(browse::list))
        .routes(routes!(browse::scan))
        .routes(routes!(browse::read, browse::cancel))
        .routes(routes!(tasks::start, tasks::list))
        .routes(routes!(tasks::detail, tasks::cancel))
        .routes(routes!(tasks::retry))
        .routes(routes!(tasks::authorize))
        .routes(routes!(tasks::pause))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn revocation_cancels_queued_reads_and_drains_in_flight_reads() {
        let runtime = Arc::new(Runtime::default());
        let old = runtime.token("owner").child_token();
        let other = runtime.token("other");
        let reading = runtime.reads.read().await;
        let revoke = tokio::spawn({
            let runtime = runtime.clone();
            async move { runtime.stop("owner").await }
        });
        old.cancelled().await;
        assert!(!revoke.is_finished());
        drop(reading);
        revoke.await.unwrap();
        assert!(!other.is_cancelled());
        assert!(!runtime.token("owner").is_cancelled());
        assert!(old.is_cancelled());
    }

    fn test_permit() -> Permit {
        Permit {
            owner: "u".into(),
            task: "t".into(),
            encrypted: false,
            cancel: CancellationToken::new(),
            keys: HashMap::new(),
            end: now() + 3600,
            deadline: tokio::time::Instant::now() + std::time::Duration::from_secs(2),
            epoch: 1,
        }
    }

    #[tokio::test]
    async fn maintenance_and_revocation_interrupt_resource_waits() {
        use crate::{backup::Control, bootstrap::open_library, http::error::conflict};
        use futures_util::FutureExt;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let control = Control::init(root.into(), root.join("objects"), Default::default())
            .await
            .unwrap();
        let app = open_library(control, false).await.unwrap();
        tokio::time::pause();
        let p = test_permit();
        let semaphore = Semaphore::new(0);
        let mut pending = std::pin::pin!(p.wait(&app, semaphore.acquire()));
        assert!(pending.as_mut().now_or_never().is_none());
        p.cancel.cancel();
        assert_eq!(pending.await.unwrap_err(), expired());
        let p = test_permit();
        let mut pending = std::pin::pin!(p.wait(&app, semaphore.acquire()));
        assert!(pending.as_mut().now_or_never().is_none());
        app.backup.pause_for_test();
        tokio::time::advance(std::time::Duration::from_millis(301)).await;
        assert_eq!(pending.await.unwrap_err(), conflict("恢复期间暂停上传"));
        // Even an immediately ready slot must not start work in maintenance.
        semaphore.add_permits(1);
        assert!(p.wait(&app, semaphore.acquire()).await.is_err());
        assert_eq!(semaphore.available_permits(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn permit_expires_even_if_wall_clock_stands_still() {
        let permit = test_permit();
        assert!(permit.check().is_ok());
        tokio::time::advance(std::time::Duration::from_secs(2)).await;
        assert!(permit.check().is_err());
    }
}
