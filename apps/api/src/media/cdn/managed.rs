use super::{App, Path, Result, crypto};
use axum::{Router, extract::Request, http::HeaderMap, response::IntoResponse};
use std::{env, io::Write};
#[cfg(unix)]
use std::{fs, io::Read, os::unix::fs::PermissionsExt};
use tower::ServiceExt;
#[cfg(windows)]
#[path = "dpapi.rs"]
mod dpapi;
#[cfg(windows)]
use dpapi::read;

pub(super) fn managed() -> bool {
    [
        "YOCHACHA_CDN_KEY",
        "YOCHACHA_CDN_KEY_FILE",
        "YOCHACHA_CDN_SOCKET",
    ]
    .iter()
    .all(|k| env::var_os(k).is_none())
}
pub(super) fn editable() -> bool {
    managed() && env::var_os("YOCHACHA_CDN_SITES").is_none()
}
#[cfg(unix)]
fn read(path: &Path) -> Option<crypto::Key> {
    use rustix::fs::{Mode, OFlags, open};
    let fd = open(
        path,
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK,
        Mode::empty(),
    )
    .ok()?;
    let file = fs::File::from(fd);
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.permissions().mode() & 0o077 != 0 || meta.len() > 128 {
        return None;
    }
    let mut encoded = zeroize::Zeroizing::new(String::new());
    file.take(129).read_to_string(&mut encoded).ok()?;
    crypto::decode(&encoded).ok()
}
pub(super) fn load(file: &Path) -> Option<crypto::Key> {
    let path = file.with_extension("key");
    if path.try_exists().ok()? || file.try_exists().ok()? {
        read(&path)
    } else {
        Some(crypto::random())
    }
}
pub(super) fn persist(file: &Path, key: &crypto::Key) -> Result<()> {
    let path = file.with_extension("key");
    if !path.try_exists()? && !file.try_exists()? {
        let mut tmp = tempfile::NamedTempFile::new_in(file.parent().unwrap())?;
        #[cfg(unix)]
        tmp.as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))?;
        #[cfg(windows)]
        tmp.write_all(&dpapi::protect(key)?)?;
        #[cfg(unix)]
        tmp.write_all(zeroize::Zeroizing::new(crypto::encode(key)).as_bytes())?;
        tmp.as_file().sync_all()?;
        tmp.persist_noclobber(&path).map_err(|e| e.error)?;
        #[cfg(unix)]
        fs::File::open(file.parent().unwrap())?.sync_all()?;
    }
    if read(&path).as_ref() != Some(key) {
        return Err(crate::http::error::denied());
    }
    Ok(())
}
fn host(headers: &HeaderMap) -> Option<&str> {
    headers.get("host")?.to_str().ok()
}
fn matches(site: &str, name: &str) -> bool {
    let Some((_, domain)) = site.split_once("://") else {
        return false;
    };
    domain.eq_ignore_ascii_case(name.trim_end_matches(":443").trim_end_matches('.'))
}
pub(super) fn gallery_site(headers: &HeaderMap, site: &str) -> bool {
    host(headers).is_some_and(|name| matches(site, name))
        || headers
            .get("origin")
            .and_then(|s| s.to_str().ok())
            .and_then(|s| s.split_once("://"))
            .is_some_and(|(_, name)| matches(site, name))
}
pub(crate) fn with_origin(app: &App, gallery: Router) -> Router {
    if !managed() {
        return gallery;
    }
    let origin = crate::origin::router(app.backup.objects.clone(), |data| {
        Box::pin(async move { super::broker::lookup(&data).await.ok() })
    });
    let app = app.clone();
    Router::new().fallback(move |req: Request| {
        let name = host(req.headers()).or_else(|| req.uri().authority().map(|a| a.as_str()));
        let is_origin = name.is_some_and(|name| matches(&app.cdn.current().public.origin, name));
        let media = req.uri().path().starts_with("/media/v1/");
        let router = if is_origin {
            origin.clone()
        } else {
            gallery.clone()
        };
        async move {
            if is_origin != media {
                return (
                    axum::http::StatusCode::NOT_FOUND,
                    [("cache-control", "no-store")],
                )
                    .into_response();
            }
            router.oneshot(req).await.unwrap()
        }
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[test]
    fn reject_exposed_or_replaced_keys() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("distribution.sealed");
        let path = file.with_extension("key");
        let key = load(&file).unwrap();
        assert!(!path.exists());
        persist(&file, &key).unwrap();
        assert!(persist(&file, &crypto::random()).is_err());
        assert!(load(&file).as_ref() == Some(&key));
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(load(&file).is_none());
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        let moved = dir.path().join("old");
        fs::rename(&path, &moved).unwrap();
        std::os::unix::fs::symlink(&moved, &path).unwrap();
        assert!(load(&file).is_none());
    }
}
