#[cfg(windows)]
pub(crate) mod desktop;
#[cfg(unix)]
mod fpk_log;
mod library;
mod previews;
use crate::http::router;
use crate::state::App;
use crate::{auth, backup, jobs};
use axum::Router;

pub(crate) use library::open_library;
use std::env;
use std::path::PathBuf;
use std::sync::Arc;

struct Stage(&'static str, std::time::Instant);

impl Stage {
    fn start(phase: &'static str) -> Self {
        tracing::info!(phase, "进入启动阶段");
        Self(phase, std::time::Instant::now())
    }
    fn next(&mut self, phase: &'static str) {
        self.finish();
        *self = Self::start(phase);
    }
    fn finish(&self) {
        tracing::info!(
            phase = self.0,
            elapsed_ms = self.1.elapsed().as_millis() as u64,
            "启动阶段完成"
        );
    }
}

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
    let started = std::time::Instant::now();
    let logging = tracing_subscriber::fmt()
        .with_target(false)
        .with_ansi(false);
    #[cfg(windows)]
    logging.with_writer(std::io::stderr).init();
    #[cfg(unix)]
    if let Some(path) =
        env::var_os("YOCHACHA_FPK_LOG").filter(|_| env::var("YOCHACHA_FPK").as_deref() == Ok("1"))
    {
        logging
            .with_writer(std::sync::Mutex::new(fpk_log::Writer::new(path.into())))
            .init();
    } else {
        logging.init();
    }
    let mut stage = Stage::start("数据目录与锁");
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
    if let Err(error) = lock.try_lock() {
        return Err(match error {
            std::fs::TryLockError::WouldBlock => "当前数据目录已被使用".into(),
            std::fs::TryLockError::Error(e) => e.into(),
        });
    }
    let address = env::var("YOCHACHA_BIND").unwrap_or_else(|_| "127.0.0.1:4380".into());
    stage.next("端口绑定");
    // Reserve the port before expensive recovery. No requests are served
    // until the library, session invalidation and router are ready.
    #[cfg(unix)]
    let listener = tokio::net::TcpListener::bind(&address).await?;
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
    {
        stage.next("媒体工具检查");
        check_media_tools().await;
    }
    stage.next("备份与恢复检查");
    let host = Arc::new(std::sync::RwLock::new(Router::new()));
    let cache = data.join("release-check.json");
    let clear_sessions = data.join("clear-sessions");
    let backup = backup::Control::init(data, media, Arc::downgrade(&host))
        .await
        .map_err(|e| e.1)?;
    stage.next("打开图库");
    let app = open_library(backup, secure).await?;
    #[cfg(windows)]
    let library_ms = started.elapsed().as_millis() as u64;
    stage.next("会话清理");
    // A byte-for-byte cold restore otherwise looks exactly like a restart.
    // Consume the operator's marker before any request can restore a login.
    if clear_sessions.try_exists()? {
        sqlx::query("DELETE FROM login_sessions")
            .execute(&app.db)
            .await?;
        tokio::fs::remove_file(clear_sessions).await?;
    }
    stage.next("备份布局准备");
    let layout = backup::layout::prepare(app.clone())
        .await
        .map_err(|e| e.1)?;
    stage.next("路由与后台任务");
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
    stage.finish();
    tracing::info!(%address, ready_ms=started.elapsed().as_millis() as u64,"画廊服务已启动");
    // A private handoff avoids polling a potentially large, rotated log.
    // The launcher still requires HTTP success from the bound listener.
    #[cfg(unix)]
    if let Some(path) = env::var_os("YOCHACHA_FPK_READY") {
        use std::io::Write;
        let mut marker = std::fs::File::create_new(path)?;
        writeln!(marker, "{}", std::process::id())?;
    }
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
    tokio::spawn(jobs::history::run(app.clone()));
    tokio::spawn(jobs::worker(app.clone()));
    *app.backup.host.upgrade().unwrap().write().unwrap() = router;
    tokio::spawn(previews::scan(app.clone()));
    tokio::spawn(backup::retention(app.clone()));
    tokio::spawn(auth::reap(app));
}
