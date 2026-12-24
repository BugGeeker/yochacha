use crate::backup::{invalid, private, restore, uuid};
use crate::http::error::{Error, Result, conflict};
use crate::state::{id, now};
use axum::Router;
use sqlx::SqlitePool;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use std::collections::HashMap;
use std::env;
use std::path::Path as FsPath;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};
use tokio::fs;
use tokio::sync::{Mutex, RwLock};
use tokio_util::sync::CancellationToken;
use zeroize::Zeroizing;

#[derive(Clone)]
pub struct Control {
    pub host: Weak<std::sync::RwLock<Router>>,
    pub(super) root: PathBuf,
    pub(crate) objects: PathBuf,
    pub(super) temp: PathBuf,
    pub(super) formal: PathBuf,
    pub generation: String,
    pub(super) db: SqlitePool,
    pub access: Arc<RwLock<()>>,
    // Status polling must work during maintenance, when access is write-locked.
    pub(super) identity: Arc<RwLock<()>>,
    pub unlink: Arc<RwLock<()>>,
    pub(super) live: Arc<Mutex<HashMap<String, Option<Zeroizing<String>>>>>,
    pub(super) reset_failed: Arc<AtomicBool>,
    pub(super) reset: Arc<Mutex<Option<super::reset::Challenge>>>,
    pub(super) maintenance: Arc<AtomicBool>,
    pub(crate) operation: Arc<Mutex<()>>,
    pub(super) leases: Arc<RwLock<()>>,
    pub(super) stops: Arc<Mutex<HashMap<String, CancellationToken>>>,
}

pub(super) fn locate(root: &FsPath, g: &str) -> PathBuf {
    if g == "base" {
        root.to_owned()
    } else {
        root.join(format!("library-{g}"))
    }
}

impl Control {
    pub fn data(&self) -> PathBuf {
        locate(&self.root, &self.generation)
    }
    pub fn media(&self) -> PathBuf {
        locate(&self.objects, &self.generation)
    }
    pub async fn wait_for_pause(&self) {
        while !self.paused() {
            tokio::time::sleep(std::time::Duration::from_millis(300)).await
        }
    }
    #[cfg(test)]
    pub(crate) fn pause_for_test(&self) {
        self.maintenance.store(true, Ordering::SeqCst);
    }
    pub fn paused(&self) -> bool {
        self.maintenance.load(Ordering::SeqCst)
    }
    pub(super) fn for_library(&self, g: String) -> Self {
        Self {
            generation: g,
            reset_failed: Default::default(),
            reset: Default::default(),
            maintenance: Default::default(),
            stops: Default::default(),
            access: Default::default(),
            identity: Default::default(),
            unlink: Default::default(),
            ..self.clone()
        }
    }
    pub async fn init(
        root: PathBuf,
        objects: PathBuf,
        host: Weak<std::sync::RwLock<Router>>,
    ) -> Result<Self> {
        let temp = root.join("transfers");
        let formal = env::var_os("YOCHACHA_BACKUPS")
            .map(PathBuf::from)
            .unwrap_or_else(|| root.join("backups"));
        private(&temp).await?;
        private(&formal).await?;
        let known = temp.join("control.sqlite").is_file();
        #[cfg(windows)]
        if !known && root.join("library.sqlite").exists() {
            return Err(conflict("活动库记录缺失"));
        }
        if known && !objects.is_dir() {
            return Err(conflict("媒体挂载目录缺失"));
        }
        private(&objects).await?;
        if fs::canonicalize(&temp).await? == fs::canonicalize(&formal).await? {
            return Err(invalid());
        }
        let db = SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(temp.join("control.sqlite"))
                    .create_if_missing(true)
                    .foreign_keys(true)
                    .synchronous(sqlx::sqlite::SqliteSynchronous::Full)
                    .busy_timeout(std::time::Duration::from_secs(10)),
            )
            .await?;
        sqlx::raw_sql("CREATE TABLE IF NOT EXISTS libraries(id TEXT PRIMARY KEY, state TEXT NOT NULL,created INTEGER NOT NULL);
 CREATE UNIQUE INDEX IF NOT EXISTS single_active ON libraries(state) WHERE state='active';
 CREATE TABLE IF NOT EXISTS media_layout_v1(
   library TEXT PRIMARY KEY REFERENCES libraries(id) ON DELETE CASCADE,
   cursor TEXT NOT NULL DEFAULT '',scanned INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS media_layout_retry(
   library TEXT REFERENCES media_layout_v1(library) ON DELETE CASCADE,
   id TEXT,after_time INTEGER NOT NULL,PRIMARY KEY(library,id));
 CREATE INDEX IF NOT EXISTS layout_retry_time ON media_layout_retry(library,after_time);
 CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,library TEXT,owner TEXT,kind TEXT,phase TEXT,total INTEGER DEFAULT 0,done INTEGER DEFAULT 0,updated INTEGER,error TEXT,identity TEXT,source TEXT);
 CREATE TABLE IF NOT EXISTS server_records(
   task TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
   directory TEXT NOT NULL, checks INTEGER NOT NULL DEFAULT 0, checked INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS blocks(task TEXT REFERENCES tasks ON DELETE CASCADE,idx INTEGER,digest TEXT,bytes INTEGER,PRIMARY KEY(task,idx));
 UPDATE tasks SET phase='failed',error='服务中断，请重试' WHERE phase NOT IN ('ready','upload','failed','done','preview','cancelled');").execute(&db).await?;
        if sqlx::query_scalar::<_, i64>("SELECT count(*) FROM libraries")
            .fetch_one(&db)
            .await?
            == 0
        {
            if root
                .read_dir()?
                .flatten()
                .any(|e| e.file_name().to_string_lossy().starts_with("library-"))
            {
                return Err(conflict("活动库记录缺失"));
            }
            sqlx::query("INSERT INTO libraries VALUES('base','active',?)")
                .bind(now())
                .execute(&db)
                .await?;
        }
        let generation: String =
            sqlx::query_scalar("SELECT id FROM libraries WHERE state='active'")
                .fetch_one(&db)
                .await?;
        if known && generation == "base" && !root.join("library.sqlite").is_file() {
            return Err(conflict("活动库文件缺失"));
        }
        if generation != "base" {
            uuid(&generation)?;
        }
        let ctrl = Self {
            host,
            root,
            objects,
            temp,
            formal,
            generation,
            db,
            access: Default::default(),
            identity: Default::default(),
            unlink: Default::default(),
            live: Default::default(),
            operation: Default::default(),
            reset_failed: Default::default(),
            reset: Default::default(),
            maintenance: Default::default(),
            leases: Default::default(),
            stops: Default::default(),
        };
        super::reset::resume(&ctrl).await?;
        restore::recover(&ctrl).await?;
        Ok(ctrl)
    }
    pub(super) async fn new_task(&self, owner: &str, kind: &str, phase: &str) -> Result<String> {
        let task = id();
        sqlx::query("INSERT INTO tasks(id,library,owner,kind,phase,updated) VALUES(?,?,?,?,?,?)")
            .bind(&task)
            .bind(&self.generation)
            .bind(owner)
            .bind(kind)
            .bind(phase)
            .bind(now())
            .execute(&self.db)
            .await?;
        Ok(task)
    }
    pub(super) async fn progress(
        &self,
        task: &str,
        phase: &str,
        done: u64,
        total: u64,
    ) -> Result<()> {
        sqlx::query("UPDATE tasks SET phase=?,done=?,total=?,updated=? WHERE id=?")
            .bind(phase)
            .bind(done as i64)
            .bind(total as i64)
            .bind(now())
            .bind(task)
            .execute(&self.db)
            .await?;
        Ok(())
    }
    pub(super) async fn cancel_task(&self, task: &str) -> Result<()> {
        sqlx::query("UPDATE tasks SET phase='cancelled',error=NULL,updated=? WHERE id=?")
            .bind(now())
            .bind(task)
            .execute(&self.db)
            .await?;
        Ok(())
    }
    pub(super) async fn fail(&self, task: &str, e: Error) {
        let _ = sqlx::query("UPDATE tasks SET phase='failed',error=?,updated=? WHERE id=?")
            .bind(e.1)
            .bind(now())
            .bind(task)
            .execute(&self.db)
            .await;
    }
    pub(super) async fn task(&self, owner: &str, task: &str) -> Result<sqlx::sqlite::SqliteRow> {
        uuid(task)?;
        Ok(
            sqlx::query("SELECT * FROM tasks WHERE id=? AND library=? AND owner=?")
                .bind(task)
                .bind(&self.generation)
                .bind(owner)
                .fetch_one(&self.db)
                .await?,
        )
    }
    pub(super) fn file(&self, task: &str) -> PathBuf {
        self.temp.join(format!("{task}.ycb"))
    }
}

// Keep throttling local to a single export. State transitions, cancellation,
// recovery and the other users of control.sqlite never pass through this gate.
pub(super) struct ProgressInterval {
    bytes: u64,
    last: Instant,
}

impl ProgressInterval {
    pub(super) fn new() -> Self {
        Self {
            bytes: 0,
            last: Instant::now(),
        }
    }
    pub(super) fn due(&mut self, done: u64, now: Instant) -> bool {
        if done - self.bytes < 32 << 20
            && now.duration_since(self.last) < Duration::from_millis(500)
        {
            return false;
        }
        self.bytes = done;
        self.last = now;
        true
    }
}

#[test]
fn packing_progress_is_bounded_by_time_or_bytes() {
    let mut interval = ProgressInterval::new();
    let start = interval.last;
    assert!(!interval.due(1 << 20, start + Duration::from_millis(499)));
    assert!(interval.due(2 << 20, start + Duration::from_millis(500)));
    let next = start + Duration::from_millis(501);
    assert!(!interval.due(33 << 20, next));
    assert!(interval.due(34 << 20, next));
    assert!(!interval.due(35 << 20, next));
}
