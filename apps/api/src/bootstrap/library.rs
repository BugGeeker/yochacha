use crate::db::migrations::migrate;
use crate::state::{App, Inner};
use crate::{backup, objects};
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
use std::sync::Arc;
use tokio::sync::Mutex;
use yo_storage::Store;

pub(crate) async fn open_library(
    backup: backup::Control,
    secure: bool,
) -> std::result::Result<App, Box<dyn std::error::Error + Send + Sync>> {
    let mut stage = super::Stage::start("连接图库数据库");
    let data = backup.data();
    let media = backup.media();
    if backup.generation != "base" && (!data.join("library.sqlite").is_file() || !media.is_dir()) {
        return Err("找不到完整的媒体库，请检查挂载".into());
    }
    let config = SqliteConnectOptions::new()
        .filename(data.join("library.sqlite"))
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(sqlx::sqlite::SqliteSynchronous::Full)
        // Six connections otherwise keep duplicate copies of gallery pages.
        .pragma("cache_size", "-768")
        .create_if_missing(backup.generation == "base")
        .busy_timeout(std::time::Duration::from_secs(10));
    let db = SqlitePoolOptions::new()
        .max_connections(6)
        .connect_with(config)
        .await?;
    stage.next("数据库迁移");
    let mut tx = db.begin().await?;
    migrate(&mut tx).await?;
    stage.next("任务复位与提交");
    sqlx::query("DELETE FROM zip_downloads WHERE expires<=?")
        .bind(crate::state::now())
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE jobs SET state='waiting' WHERE state IN ('running','pending')")
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE fnos_tasks SET state=CASE WHEN state='running' THEN 'waiting' ELSE state END, expires=0 WHERE state IN ('running','paused','blocked','waiting')")
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    stage.next("媒体存储初始化");
    let resources = crate::jobs::Resources::detect();
    let (mode, n) = sqlx::query_as::<_, (crate::jobs::Performance, i64)>(
        "SELECT performance,workers FROM settings",
    )
    .fetch_optional(&db)
    .await?
    .unwrap_or((crate::jobs::Performance::Auto, 2));
    resources.configure(mode, n);
    let app = App(Arc::new(Inner {
        fnos: Default::default(),
        cdn: crate::media::cdn::Service::load(&data, secure),
        db,
        backup,
        store: Store::init(&media).await?,
        secure,
        sessions: Default::default(),
        grants: Default::default(),
        gate: Mutex::new(()),
        write_lock: Arc::new(Mutex::new(())),
        resources,
        zip_backfill: Default::default(),
        reading_skips: Default::default(),
        kdf: Default::default(),
        login_limits: Default::default(),
        login_pow: Default::default(),
        attempts: Default::default(),
        favorite_events: tokio::sync::broadcast::channel(64).0,
        cover_events: Default::default(),
        media_activity: Default::default(),
        readers: Default::default(),
    }));
    stage.next("暂存回收");
    objects::recover_staging(&app).await.map_err(|e| e.1)?;
    stage.finish();
    Ok(app)
}
