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
    let mut tx = db.begin().await?;
    migrate(&mut tx).await?;
    sqlx::query("DELETE FROM zip_downloads WHERE expires<=?")
        .bind(crate::state::now())
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE jobs SET state='waiting' WHERE state IN ('running','pending')")
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT OR IGNORE INTO preview_repairs(asset) SELECT m.asset FROM variants m WHERE m.purpose='main' AND NOT EXISTS (SELECT 1 FROM variants t WHERE t.asset=m.asset AND t.purpose='thumb')").execute(&mut *tx).await?;
    sqlx::query("UPDATE fnos_tasks SET state='waiting' WHERE state='running'")
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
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
        resources,
        zip_backfill: Default::default(),
        reading_skips: Default::default(),
        kdf: Default::default(),
        login_limits: Default::default(),
        login_pow: Default::default(),
        attempts: Default::default(),
        cover_events: Default::default(),
        media_activity: Default::default(),
        readers: Default::default(),
    }));
    objects::recover_staging(&app).await.map_err(|e| e.1)?;
    Ok(app)
}
