#[cfg(windows)]
pub(crate) mod desktop;
mod library;
use crate::http::router;
use crate::state::App;
use crate::{auth, backup, jobs};
use axum::Router;

pub(crate) use library::open_library;
use std::env;
use std::path::PathBuf;
use std::sync::Arc;

async fn check_media_tools() {
    #[cfg(windows)]
    let started = std::time::Instant::now();
    let missing_tools = yo_media::missing_tools().await;
    if !missing_tools.is_empty() {
        tracing::warn!(?missing_tools, "部分媒体处理工具不可用，失败时将保留原件");
    }
    #[cfg(windows)]
    tracing::info!(
        probe_ms = started.elapsed().as_millis() as u64,
        "媒体工具检查完成"
    );
}

pub(crate) async fn run() -> std::result::Result<(), Box<dyn std::error::Error + Send + Sync>> {
    #[cfg(windows)]
    let started = std::time::Instant::now();
    let logging = tracing_subscriber::fmt().with_target(false);
    #[cfg(windows)]
    let logging = logging.with_writer(std::io::stderr).with_ansi(false);
    logging.init();
    let data = PathBuf::from(env::var("YOCHACHA_DATA").unwrap_or_else(|_| "data".into()));
    let media = env::var_os("YOCHACHA_MEDIA")
        .map(PathBuf::from)
        .unwrap_or_else(|| data.join("objects"));
    tokio::fs::create_dir_all(&data).await?;
    let lock = std::fs::File::options()
        .create(true)
        .write(true)
        .truncate(false)
        .open(data.join("service.lock"))?;
    lock.try_lock().map_err(|_| "当前数据目录已被使用")?;
    let address = env::var("YOCHACHA_BIND").unwrap_or_else(|_| "127.0.0.1:4380".into());
    #[cfg(windows)]
    let listener = desktop::bind(&address).await.inspect_err(|_| {
        if env::var_os("YOCHACHA_TRAY").is_some() {
            use std::io::Write;
            let _ = writeln!(std::io::stdout().lock(), "BIND_FAILED");
        }
    })?;
    let secure = env::var("YOCHACHA_SECURE")
        .map(|v| v != "0")
        .unwrap_or(!address.starts_with("127.0.0.1:"));
    #[cfg(unix)]
    check_media_tools().await;
    let host = Arc::new(std::sync::RwLock::new(Router::new()));
    let cache = data.join("release-check.json");
    let clear_sessions = data.join("clear-sessions");
    let backup = backup::Control::init(data, media, Arc::downgrade(&host))
        .await
        .map_err(|e| e.1)?;
    let app = open_library(backup, secure).await?;
    #[cfg(windows)]
    let library_ms = started.elapsed().as_millis() as u64;
    // A byte-for-byte cold restore otherwise looks exactly like a restart.
    // Consume the operator's marker before any request can restore a login.
    if clear_sessions.try_exists()? {
        sqlx::query("DELETE FROM login_sessions")
            .execute(&app.db)
            .await?;
        tokio::fs::remove_file(clear_sessions).await?;
    }
    #[cfg(unix)]
    let listener = tokio::net::TcpListener::bind(&address).await?;
    let layout = backup::layout::prepare(app.clone())
        .await
        .map_err(|e| e.1)?;
    install(app);
    crate::media::cdn::listen();
    let router = Router::new().fallback(move |req: axum::extract::Request| {
        use tower::ServiceExt;
        let service = host.read().unwrap().clone();
        async move { service.oneshot(req).await.unwrap() }
    });
    // Library restores replace the inner router. Keep one checker per process.
    let router = router.layer(axum::Extension(crate::updates::start(cache).await));
    #[cfg(windows)]
    {
        // This diagnostic only logs warnings. Setup still checks the actual
        // tools before accepting a new library, even while the probe runs.
        tracing::info!(
            library_ms,
            ready_ms = started.elapsed().as_millis() as u64,
            "服务启动计时"
        );
        tokio::spawn(check_media_tools());
    }
    tracing::info!(%address,"画廊服务已启动");
    tokio::spawn(layout);
    #[cfg(windows)]
    if env::var_os("YOCHACHA_TRAY").is_some() {
        tokio::select! {
            result = std::future::IntoFuture::into_future(axum::serve(listener, router.layer(axum::middleware::from_fn(desktop::track)))) => result?,
            () = desktop::commands() => {}
        }
        return Ok(());
    }
    axum::serve(listener, router).await?;
    drop(lock);
    Ok(())
}

pub(crate) fn install(app: App) {
    #[cfg(windows)]
    desktop::activate(&app);
    crate::media::cdn::activate(&app);
    let router = router::build(&app);
    tokio::spawn(jobs::worker(app.clone()));
    *app.backup.host.upgrade().unwrap().write().unwrap() = router;
    tokio::spawn(backup::retention(app.clone()));
    tokio::spawn(auth::reap(app));
}
