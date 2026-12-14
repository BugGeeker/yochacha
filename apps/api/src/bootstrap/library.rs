use crate::db::migrations::migrate;
use crate::state::{App, Inner};
use crate::{backup, objects};
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
use std::env;
use std::sync::Arc;
use tokio::sync::{Mutex, Semaphore};
use yo_crypto as crypto;
use yo_storage::Store;

pub(crate) async fn open_library(
    backup: backup::Control,
    secure: bool,
) -> std::result::Result<App, Box<dyn std::error::Error + Send + Sync>> {
    let data = backup.data();
    let media = backup.media();
    let address = env::var("YOCHACHA_BIND").unwrap_or_else(|_| "127.0.0.1:4380".into());
    if backup.generation != "base" && (!data.join("library.sqlite").is_file() || !media.is_dir()) {
        return Err("找不到完整的媒体库，请检查挂载".into());
    }
    let config = SqliteConnectOptions::new()
        .filename(data.join("library.sqlite"))
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(sqlx::sqlite::SqliteSynchronous::Full)
        .create_if_missing(backup.generation == "base")
        .busy_timeout(std::time::Duration::from_secs(10));
    let db = SqlitePoolOptions::new()
        .max_connections(6)
        .connect_with(config)
        .await?;
    let mut tx = db.begin().await?;
    migrate(&mut tx).await?;
    sqlx::query("UPDATE jobs SET state='waiting' WHERE state IN ('running','pending','cleanup')")
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let mut setup_file = None;
    let setup = if sqlx::query_scalar::<_, i64>("SELECT count(*) FROM settings")
        .fetch_one(&db)
        .await?
        == 0
    {
        let token = env::var("YOCHACHA_SETUP_TOKEN")
            .ok()
            .filter(|s| s.len() >= 16);
        if token.is_none()
            && (address.starts_with("127.0.0.1:")
                || env::var("YOCHACHA_LOCAL_SETUP").as_deref() == Ok("1"))
        {
            use std::io::Write;
            let path = data.join("setup-token");
            if !path.exists() {
                let mut opts = std::fs::OpenOptions::new();
                let f = opts.write(true).create_new(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    f.mode(0o600);
                }
                writeln!(f.open(&path)?, "{}", crypto::encode(&crypto::random()))?;
            }
            tracing::info!(file=?path,"首次初始化凭据仅保存在本机");
            let token = std::fs::read_to_string(&path)?.trim().to_owned();
            if token.len() < 16 {
                return Err("初始化凭据过短".into());
            }
            setup_file = Some(path);
            Some(token)
        } else {
            Some(token.ok_or("首次部署请配置至少 16 字符的 YOCHACHA_SETUP_TOKEN")?)
        }
    } else {
        None
    };
    let app = App(Arc::new(Inner {
        cdn: crate::media::cdn::Service::load(&data, secure),
        db,
        backup,
        store: Store::init(&media).await?,
        setup,
        setup_file,
        secure,
        sessions: Default::default(),
        grants: Default::default(),
        gate: Mutex::new(()),
        kdf: Semaphore::new(2),
        attempts: Default::default(),
        cover_events: Default::default(),
        readers: Default::default(),
    }));
    objects::recover_staging(&app).await.map_err(|e| e.1)?;
    Ok(app)
}
