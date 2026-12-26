use crate::auth::User;
use crate::http::error::Result;
use crate::{backup, jobs};
use sqlx::SqlitePool;
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex;
use tokio::sync::RwLock;
use uuid::Uuid;
use yo_storage::Store;

pub(crate) type Tx<'a> = sqlx::Transaction<'a, sqlx::Sqlite>;

// Every writer in this process enters SQLite through one async mutex. SQLite
// already allows only one writer; waiting here avoids pool busy timeouts and
// lets reads continue in WAL mode without being queued behind writes.
pub(crate) struct WriteTx {
    tx: Option<Tx<'static>>,
    _guard: tokio::sync::OwnedMutexGuard<()>,
}
impl std::ops::Deref for WriteTx {
    type Target = sqlx::SqliteConnection;
    fn deref(&self) -> &Self::Target {
        &**self.tx.as_ref().expect("transaction already finished")
    }
}
impl std::ops::DerefMut for WriteTx {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut **self.tx.as_mut().expect("transaction already finished")
    }
}
impl WriteTx {
    pub(crate) async fn commit(mut self) -> sqlx::Result<()> {
        self.tx
            .take()
            .expect("transaction already finished")
            .commit()
            .await
    }
    #[allow(dead_code)]
    pub(crate) async fn rollback(mut self) -> sqlx::Result<()> {
        self.tx
            .take()
            .expect("transaction already finished")
            .rollback()
            .await
    }
}
pub(crate) fn id() -> String {
    Uuid::new_v4().to_string()
}

pub(crate) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

#[derive(Clone)]
pub(crate) struct App(pub(crate) Arc<Inner>);
pub(crate) struct Inner {
    pub(crate) fnos: crate::imports::fnos::Runtime,
    pub(crate) cdn: crate::media::cdn::Service,
    pub(crate) backup: backup::Control,
    pub(crate) db: SqlitePool,
    pub(crate) store: Store,
    pub(crate) secure: bool,
    pub(crate) sessions: RwLock<HashMap<String, User>>,
    pub(crate) grants: RwLock<HashMap<String, jobs::Grant>>,
    pub(crate) gate: Mutex<()>,
    pub(crate) write_lock: Arc<Mutex<()>>,
    pub(crate) resources: jobs::Resources,
    pub(crate) zip_backfill: crate::media::Backfill,
    // try_lock limits lazy encodes to one. Only rejected immutable versions are kept.
    pub(crate) reading_skips: Arc<Mutex<VecDeque<String>>>,
    pub(crate) kdf: crate::auth::Kdf,
    pub(crate) login_limits: crate::auth::LoginLimits,
    pub(crate) login_pow: crate::auth::LoginPow,
    pub(crate) attempts: Mutex<HashMap<String, Vec<Instant>>>,
    pub(crate) favorite_events: tokio::sync::broadcast::Sender<String>,
    pub(crate) cover_events: std::sync::Mutex<HashMap<String, u64>>,
    pub(crate) media_activity: crate::media::Activity,
    pub(crate) readers: Arc<std::sync::Mutex<HashMap<String, usize>>>,
}

impl std::ops::Deref for App {
    type Target = Inner;
    fn deref(&self) -> &Inner {
        &self.0
    }
}

impl App {
    // Retry only acquisition. No user statements have run, even if BEGIN
    // exhausted SQLite's own busy timeout. Never replay an uncertain COMMIT.
    pub(crate) async fn import_transaction(
        &self,
        task: Option<&str>,
        phase: &'static str,
    ) -> Result<WriteTx> {
        self.begin_write(task, phase).await
    }
    async fn begin_write(&self, task: Option<&str>, phase: &'static str) -> Result<WriteTx> {
        let mut guard = Some(self.write_lock.clone().lock_owned().await);
        let start = Instant::now();
        for delay in [100, 400, 0] {
            let failure = match self.db.begin_with("BEGIN IMMEDIATE").await {
                Ok(tx) => {
                    return Ok(WriteTx {
                        tx: Some(tx),
                        _guard: guard.take().expect("write lock"),
                    });
                }
                Err(e) => crate::http::error::Error::from(e),
            };
            let wait_ms = start.elapsed().as_millis() as u64;
            if let Some(task) = task {
                tracing::warn!(task, phase, wait_ms, "fnOS write transaction wait");
            }
            if delay == 0 || wait_ms >= 15000 || failure != crate::http::error::BUSY {
                return Err(failure);
            }
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
        }
        unreachable!()
    }
    pub(crate) async fn transaction(&self) -> Result<WriteTx> {
        self.begin_write(None, "write").await
    }
}

#[tokio::test]
async fn fnos_retries_busy_begin_but_never_replays_writes() {
    use crate::{backup::Control, bootstrap::open_library, http::error::BUSY};
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let control = Control::init(root.into(), root.join("objects"), Default::default())
        .await
        .unwrap();
    let app = open_library(control, false).await.unwrap();
    let mut connections = Vec::new();
    for _ in 0..app.db.options().get_max_connections() {
        let mut c = app.db.acquire().await.unwrap();
        sqlx::query("PRAGMA busy_timeout=1")
            .execute(&mut *c)
            .await
            .unwrap();
        connections.push(c);
    }
    drop(connections);
    // Simulate a writer outside this process without taking the app's queue.
    let lock = app.db.begin_with("BEGIN IMMEDIATE").await.unwrap();
    let started = Instant::now();
    assert!(matches!(
        app.import_transaction(Some("task"), "test").await,
        Err(BUSY)
    ));
    assert!(started.elapsed() >= std::time::Duration::from_millis(500));
    let release = async {
        tokio::time::sleep(std::time::Duration::from_millis(40)).await;
        lock.rollback().await.unwrap();
    };
    let (tx, ()) = tokio::join!(app.import_transaction(Some("task"), "test"), release);
    tx.unwrap().rollback().await.unwrap();
    app.db.close().await;
}
