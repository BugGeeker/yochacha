//! 全库操作的任务记录和活动库指针独立于画廊，切换时仍可查询。
use crate::http::error::{Error, Result, bad, conflict};
use crate::state::App;
use axum::extract::DefaultBodyLimit;
use axum::http::StatusCode;
use std::path::Path as FsPath;
use tokio::fs;
use uuid::Uuid;
mod archive;
mod export;
pub(crate) mod layout;
mod records;
mod reset;
mod restore;
mod upload;

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        tracing::warn!(kind=?e.kind(), os_code=?e.raw_os_error(),"备份存储操作失败");
        Self(
            StatusCode::INTERNAL_SERVER_ERROR,
            "请检查备份文件、磁盘空间与读写权限",
        )
    }
}

fn invalid() -> Error {
    bad("备份格式、内容或密码不正确")
}

fn busy() -> Error {
    conflict("已有任务正在使用这些文件，请稍后重试")
}

fn uuid(s: &str) -> Result<Uuid> {
    let n = Uuid::parse_str(s).map_err(|_| invalid())?;
    if n.to_string() != s {
        return Err(invalid());
    }
    Ok(n)
}

async fn private(path: &FsPath) -> Result<()> {
    let mut b = fs::DirBuilder::new();
    b.recursive(true);
    #[cfg(unix)]
    b.mode(0o700);
    b.create(path).await?;
    if !fs::symlink_metadata(path).await?.is_dir() {
        return Err(invalid());
    }
    Ok(())
}

#[cfg(windows)]
pub(crate) fn free(path: &FsPath) -> Result<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let path = path
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect::<Vec<_>>();
    let mut available = 0;
    // SAFETY: nul-terminated path and one valid output pointer.
    if unsafe {
        GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(available)
}

#[cfg(unix)]
pub(crate) fn free(path: &FsPath) -> Result<u64> {
    let v = rustix::fs::statvfs(path).map_err(std::io::Error::from)?;
    Ok((v.f_bavail as u64).saturating_mul(v.f_frsize as u64))
}

async fn sync_dir(path: &FsPath) -> Result<()> {
    #[cfg(unix)]
    fs::File::open(path).await?.sync_all().await?;
    #[cfg(windows)]
    if !fs::symlink_metadata(path).await?.is_dir() {
        return Err(invalid());
    }
    Ok(())
}
mod control;
mod identity;
mod listing;
mod maintenance;
mod retention;
pub(crate) use control::Control;
use control::locate;
use identity::actor;
pub(crate) use identity::verify;

pub(crate) use listing::Task;
use listing::summary;

pub(crate) use maintenance::maintenance;
pub(crate) use retention::retention;
use utoipa_axum::{
    router::{OpenApiRouter, UtoipaMethodRouterExt},
    routes,
};
pub(crate) fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .routes(routes!(listing::list, export::begin))
        .routes(routes!(retention::clear))
        .routes(routes!(export::stop))
        .routes(routes!(export::download))
        .routes(routes!(upload::start))
        .routes(routes!(upload::check))
        .routes(routes!(upload::chunk).layer(DefaultBodyLimit::max(upload::CHUNK)))
        .routes(routes!(upload::finish))
        .routes(routes!(restore::preview))
        .routes(routes!(restore::start))
        .routes(routes!(listing::restore_status))
        .routes(routes!(restore::remove))
        .routes(routes!(reset::prepare))
        .routes(routes!(reset::confirm))
}
