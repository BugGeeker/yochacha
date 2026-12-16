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
    pub(crate) resources: jobs::Resources,
    pub(crate) zip_backfill: crate::media::Backfill,
    // try_lock limits lazy encodes to one. Only rejected immutable versions are kept.
    pub(crate) reading_skips: Arc<Mutex<VecDeque<String>>>,
    pub(crate) kdf: crate::auth::Kdf,
    pub(crate) login_limits: crate::auth::LoginLimits,
    pub(crate) login_pow: crate::auth::LoginPow,
    pub(crate) attempts: Mutex<HashMap<String, Vec<Instant>>>,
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
    pub(crate) async fn transaction(&self) -> Result<Tx<'static>> {
        Ok(self.db.begin_with("BEGIN IMMEDIATE").await?)
    }
}
