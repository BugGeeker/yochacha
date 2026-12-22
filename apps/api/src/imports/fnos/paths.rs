use crate::http::error::{Result, conflict, denied};
#[cfg(unix)]
use crate::http::error::{bad, missing};
#[cfg(unix)]
use axum::body::Bytes;
#[cfg(unix)]
use http_body_util::{BodyExt, Full, Limited};
#[cfg(unix)]
use hyper::Request;
#[cfg(unix)]
use hyper_util::rt::TokioIo;
#[cfg(unix)]
use rustix::fs::{self, AtFlags, FileType, Mode, OFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    env,
    fs::File,
    path::{Path, PathBuf},
};
use utoipa::ToSchema;

pub(super) type Roots = BTreeMap<String, PathBuf>;
#[derive(Deserialize, Serialize, Clone, ToSchema)]
pub(crate) struct FnosRef {
    pub root: String,
    pub path: String,
}
#[derive(Serialize, ToSchema)]
pub(super) struct FnosEntry {
    pub source: FnosRef,
    pub name: String,
    pub directory: bool,
    pub size: u64,
}

#[cfg(windows)]
async fn gateway(_: String, _: &Path) -> Option<Vec<String>> {
    None
}
#[cfg(unix)]
async fn gateway(token: String, socket: &Path) -> Option<Vec<String>> {
    let conn = tokio::net::UnixStream::connect(socket).await.ok()?;
    let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(conn))
        .await
        .ok()?;
    tokio::spawn(async move {
        let _ = conn.await;
    });
    let payload = serde_json::json!({
        "reqId": crate::state::id(),
        "appName": "yochacha",
        "req": "trim.file.getSharedAccessibleFolders",
        "data": {}
    });
    let req = Request::post("/api/v1/trimapp")
        .header("host", "localhost")
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .body(Full::new(Bytes::from(payload.to_string())))
        .ok()?;
    let res = sender.send_request(req).await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    let bytes = Limited::new(res.into_body(), 1024 * 1024)
        .collect()
        .await
        .ok()?
        .to_bytes();
    let response: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    if response["code"] != 0 {
        return None;
    }
    serde_json::from_value(response["data"]["paths"].clone()).ok()
}

// The gateway is authoritative when configured. Never fall back to stale startup
// paths after a gateway error or an empty response (including a revocation).
pub(super) async fn roots(owner: &str, epoch: i64) -> Result<Roots> {
    let paths = match env::var("TRIM_API_TOKEN") {
        Ok(token) if !token.is_empty() => tokio::time::timeout(
            std::time::Duration::from_secs(5),
            gateway(
                token,
                Path::new("/var/run/trim_open_gateway_apiscope.socket"),
            ),
        )
        .await
        .ok()
        .flatten()
        .ok_or_else(|| conflict("无法读取 fnOS 授权目录，请刷新重试"))?,
        _ => env::var("TRIM_DATA_ACCESSIBLE_PATHS")
            .unwrap_or_default()
            .split(':')
            .map(String::from)
            .collect(),
    };
    Ok(paths
        .into_iter()
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.parent().is_some())
        .map(|p| {
            let key = format!(
                "{:x}",
                Sha256::digest(format!("{owner}/{epoch}/{}", p.display()))
            );
            (key, p)
        })
        .collect())
}

pub(super) fn directory_name(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}
#[cfg(unix)]
fn validate(path: &str) -> Result<()> {
    if !path.is_empty()
        && path
            .split('/')
            .any(|c| matches!(c, "" | "." | "..") || c.contains(['\\', '\0']))
    {
        return Err(bad("请求参数无效"));
    }
    Ok(())
}
// On fnOS an ancestor of an authorized directory can itself be renamed.
// Pin each component, including those above the authorized directory.
#[cfg(target_os = "linux")]
fn open_root(path: &Path, flags: OFlags) -> Result<std::os::fd::OwnedFd> {
    use std::path::Component;
    let mut dir = fs::open(
        "/",
        OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .map_err(|_| denied())?;
    let mut components = path.components().peekable();
    if components.next() != Some(Component::RootDir) {
        return Err(denied());
    }
    while let Some(part) = components.next() {
        let Component::Normal(name) = part else {
            return Err(denied());
        };
        let mode = if components.peek().is_none() {
            flags
        } else {
            OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC | OFlags::NOFOLLOW
        };
        dir = fs::openat(&dir, name, mode, Mode::empty()).map_err(|_| denied())?;
    }
    Ok(dir)
}
#[cfg(all(unix, not(target_os = "linux")))]
fn open_root(path: &Path, flags: OFlags) -> Result<std::os::fd::OwnedFd> {
    fs::open(path, flags, Mode::empty()).map_err(|_| denied())
}

#[cfg(windows)]
impl FnosRef {
    pub(super) fn input(&self, _: &Roots) -> Result<File> {
        Err(denied())
    }
    pub(super) fn open(&self, _: &Roots) -> Result<File> {
        Err(denied())
    }
    pub(super) fn list(&self, _: &File) -> Result<Vec<FnosEntry>> {
        Err(denied())
    }
}
#[cfg(windows)]
pub(super) fn stamp(_: &std::fs::Metadata) -> String {
    String::new()
}
#[cfg(unix)]
impl FnosRef {
    // Traverse by descriptor. No string prefix comparison, canonicalize/open race,
    // symlinks, or blocking reads from a FIFO.
    pub(super) fn open(&self, roots: &Roots) -> Result<File> {
        self.open_with(roots, false)
    }
    pub(super) fn input(&self, roots: &Roots) -> Result<File> {
        self.open_with(roots, true)
    }
    fn open_with(&self, roots: &Roots, importing: bool) -> Result<File> {
        validate(&self.path)?;
        let root = roots.get(&self.root).ok_or_else(denied)?;
        let directory_error = || conflict("源目录不可访问");
        let flags =
            OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::NOCTTY;
        let mut fd = open_root(root, flags | OFlags::DIRECTORY)
            .map_err(|e| if importing { directory_error() } else { e })?;
        let mut parts = self.path.split('/').filter(|p| !p.is_empty()).peekable();
        while let Some(part) = parts.next() {
            let directory = parts.peek().is_some();
            if !directory {
                let stat =
                    fs::statat(&fd, part, AtFlags::SYMLINK_NOFOLLOW).map_err(|_| missing())?;
                if !matches!(
                    FileType::from_raw_mode(stat.st_mode),
                    FileType::RegularFile | FileType::Directory
                ) {
                    return Err(denied());
                }
            }
            fd = fs::openat(
                &fd,
                part,
                if directory {
                    flags | OFlags::DIRECTORY
                } else {
                    flags
                },
                Mode::empty(),
            )
            .map_err(|_| {
                if importing && directory {
                    directory_error()
                } else {
                    missing()
                }
            })?;
        }
        let f = File::from(fd);
        let meta = f.metadata().map_err(|_| missing())?;
        if !meta.is_file() && !meta.is_dir() {
            return Err(denied());
        }
        Ok(f)
    }
    pub(super) fn list(&self, dir: &File) -> Result<Vec<FnosEntry>> {
        let mut items = Vec::new();
        for e in fs::Dir::read_from(dir).map_err(|_| missing())? {
            let e = e.map_err(|_| missing())?;
            let Ok(name) = e.file_name().to_str() else {
                continue;
            };
            if matches!(name, "." | "..") || name.contains('\\') {
                continue;
            }
            let Ok(stat) = fs::statat(dir, name, AtFlags::SYMLINK_NOFOLLOW) else {
                continue;
            };
            let directory = match FileType::from_raw_mode(stat.st_mode) {
                FileType::RegularFile => false,
                FileType::Directory => true,
                _ => continue,
            };
            let path = if self.path.is_empty() {
                name.to_owned()
            } else {
                format!("{}/{name}", self.path)
            };
            items.push(FnosEntry {
                name: name.to_owned(),
                source: FnosRef {
                    root: self.root.clone(),
                    path,
                },
                directory,
                size: stat.st_size.max(0) as u64,
            });
        }
        items.sort_by(|a, b| b.directory.cmp(&a.directory).then(a.name.cmp(&b.name)));
        Ok(items)
    }
}
#[cfg(unix)]
pub(super) fn stamp(meta: &std::fs::Metadata) -> String {
    use std::os::unix::fs::MetadataExt;
    format!(
        "{}:{}:{}:{}:{}:{}:{}",
        meta.dev(),
        meta.ino(),
        meta.len(),
        meta.mtime(),
        meta.mtime_nsec(),
        meta.ctime(),
        meta.ctime_nsec()
    )
}

#[cfg(unix)]
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn gateway_tracks_grants_and_revocation() {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
        let tmp = tempfile::tempdir().unwrap();
        let socket = tmp.path().join("gateway");
        let server = tokio::net::UnixListener::bind(&socket).unwrap();
        let serve = tokio::spawn(async move {
            for response in [
                r#"{"code":0,"data":{"paths":["/volume1/图片"]}}"#,
                r#"{"code":0,"data":{"paths":[]}}"#,
                r#"{"code":403,"data":{"paths":["/volume1/图片"]}}"#,
            ] {
                let (stream, _) = server.accept().await.unwrap();
                let mut conn = BufReader::new(stream);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert_ne!(conn.read_line(&mut headers).await.unwrap(), 0);
                }
                assert!(headers.starts_with("POST /api/v1/trimapp HTTP/1.1"));
                assert!(headers.contains("authorization: Bearer test-token"));
                let len = headers
                    .lines()
                    .find_map(|s| s.strip_prefix("content-length: "))
                    .unwrap()
                    .parse()
                    .unwrap();
                let mut bytes = vec![0; len];
                conn.read_exact(&mut bytes).await.unwrap();
                let req: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                assert_eq!(req["appName"], "yochacha");
                assert_eq!(req["req"], "trim.file.getSharedAccessibleFolders");
                conn.get_mut()
                    .write_all(
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{response}",
                            response.len()
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
            }
        });
        let read = || gateway("test-token".into(), &socket);
        assert_eq!(read().await.unwrap(), ["/volume1/图片"]);
        assert_eq!(read().await, Some(vec![]));
        assert_eq!(read().await, None);
        serve.await.unwrap();
    }
    #[test]
    fn restrict_to_granted_tree() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("allowed");
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("图.jpg"), [1]).unwrap();
        std::fs::write(tmp.path().join("outside"), [2]).unwrap();
        std::os::unix::fs::symlink(tmp.path(), dir.join("loop")).unwrap();
        let roots = Roots::from([("a".into(), dir)]);
        let get = |s: &str| FnosRef {
            root: "a".into(),
            path: s.into(),
        };
        let root = get("");
        assert_eq!(root.list(&root.open(&roots).unwrap()).unwrap().len(), 1);
        assert!(get("图.jpg").open(&roots).is_ok());
        for s in [
            "/outside",
            "../outside",
            "loop/outside",
            "./图.jpg",
            "x//foo",
            "loop",
        ] {
            assert!(get(s).open(&roots).is_err());
        }
        assert!(get("图.jpg").open(&Roots::new()).is_err());
    }
}
