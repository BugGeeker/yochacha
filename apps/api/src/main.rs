mod auth;
mod backup;
mod bootstrap;
mod collections;
mod creators;
mod db;
mod gallery;
mod http;
mod imports;
mod jobs;
mod media;
mod objects;
mod openapi;
mod origin;
mod profiles;
mod state;
mod studios;
mod updates;

fn main() -> std::result::Result<(), Box<dyn std::error::Error + Send + Sync>> {
    if std::env::args_os().nth(1).is_some_and(|v| v == "openapi") {
        println!("{}", serde_json::to_string_pretty(&openapi::document())?);
        return Ok(());
    }
    // Protect new databases, WAL files and restored libraries even when the
    // binary is started directly. Keep stricter caller settings, before Tokio.
    #[cfg(unix)]
    {
        use rustix::{fs::Mode, process::umask};
        let private = Mode::RWXG | Mode::RWXO;
        let inherited = umask(private);
        umask(inherited | private);
    }
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    tune_allocator();
    tokio::runtime::Runtime::new()?.block_on(bootstrap::run())
}

// glibc 的动态阈值会让后续大图、密码派生缓冲区留在工作线程的堆中。
// 固定大块分配和归还阈值，避免逐任务扫描所有 arena。
#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn tune_allocator() {
    if std::env::var_os("MALLOC_MMAP_THRESHOLD_").is_some()
        || std::env::var_os("MALLOC_TRIM_THRESHOLD_").is_some()
        || std::env::var_os("GLIBC_TUNABLES")
            .is_some_and(|s| s.to_string_lossy().contains("glibc.malloc."))
    {
        return;
    }
    const THRESHOLD: libc::c_int = 256 * 1024;
    // SAFETY: 在启动 Tokio 和工作线程之前调用，参数为 glibc 支持的正字节数。
    unsafe {
        libc::mallopt(libc::M_MMAP_THRESHOLD, THRESHOLD);
        libc::mallopt(libc::M_TRIM_THRESHOLD, THRESHOLD);
    }
}
