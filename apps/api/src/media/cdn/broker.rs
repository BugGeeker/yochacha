// 仅本机 Unix socket。按请求检查当前库，不跨恢复持有旧库或授权快照。
use super::*;
use crate::state::Inner;
use sha2::{Digest, Sha256};
use std::sync::Weak;
use subtle::ConstantTimeEq;
#[cfg(unix)]
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    time::{Duration, timeout},
};
use uuid::Uuid;
static ACTIVE: RwLock<Weak<Inner>> = RwLock::new(Weak::new());

pub(crate) fn activate(app: &App) {
    *ACTIVE.write().unwrap() = Arc::downgrade(&app.0)
}
#[cfg(windows)]
pub(crate) fn listen() {}
#[cfg(unix)]
pub(crate) fn listen() {
    let Some(path) = env::var_os("YOCHACHA_CDN_SOCKET") else {
        return;
    };
    tokio::spawn(async move {
        use std::os::unix::fs::{FileTypeExt, PermissionsExt};
        if std::fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_socket()) {
            if UnixStream::connect(&path).await.is_ok() {
                tracing::warn!("回源套接字已占用");
                return;
            }
            let _ = std::fs::remove_file(&path);
        }
        let Ok(listener) = UnixListener::bind(&path) else {
            tracing::warn!("无法启动回源发布查询");
            return;
        };
        if std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).is_err() {
            return;
        }
        let slots = Arc::new(Semaphore::new(32));
        while let Ok((mut socket, _)) = listener.accept().await {
            let Ok(permit) = slots.clone().try_acquire_owned() else {
                continue;
            };
            tokio::spawn(async move {
                let _permit = permit;
                let _ = timeout(Duration::from_secs(3), async {
                    let mut data = Vec::new();
                    (&mut socket).take(8192).read_to_end(&mut data).await?;
                    let result = lookup(&data).await;
                    socket.write_all(&result.unwrap_or_default()).await
                })
                .await;
            });
        }
    });
}
pub(super) async fn lookup(data: &[u8]) -> Result<Vec<u8>> {
    let (path, headers): (String, Vec<(String, [u8; 32])>) =
        serde_json::from_slice(data).map_err(|_| denied())?;
    let app = App(ACTIVE.read().unwrap().upgrade().ok_or_else(denied)?);
    let cfg = app.cdn.current();
    let d = &cfg.public;
    let mut candidates = headers
        .iter()
        .filter(|(k, _)| k.eq_ignore_ascii_case(&d.header));
    let (_, hash) = candidates.next().ok_or_else(denied)?;
    if candidates.next().is_some() {
        return Err(denied());
    }
    let matches = |s: &str| bool::from(Sha256::digest(s.as_bytes()).as_slice().ct_eq(hash));
    if app.backup.paused()
        || cfg.auth.is_empty()
        || !(matches(&cfg.auth)
            || cfg
                .previous
                .as_ref()
                .is_some_and(|(s, t)| *t > now() && matches(s)))
    {
        return Err(denied());
    }
    let reply = |len: u64, probe: &[u8]| {
        serde_json::to_vec(&(&app.backup.generation, len, d.days, probe)).map_err(|_| denied())
    };
    if let Some(p) = &*app.cdn.probe.read().unwrap()
        && p.path == path
        && p.expires > now()
    {
        return reply(0, &p.cipher);
    }
    let prefix = format!("/media/v1/{}/{}/", cfg.namespace, d.blocks);
    let (v, _) = path
        .strip_prefix(&prefix)
        .and_then(|p| p.split_once('/'))
        .ok_or_else(denied)?;
    if !d.enabled || !Uuid::parse_str(v).is_ok_and(|u| u.to_string() == v) {
        return Err(denied());
    }
    let (size, purpose, mime): (i64, String, String) = sqlx::query_as(
        "SELECT v.size,v.purpose,v.mime FROM variants v
         JOIN assets a ON a.id=v.asset JOIN settings s ON s.id=1
         WHERE v.id=? AND s.encrypted=1 AND a.visible=1 AND v.wrapped IS NOT NULL
         AND v.verified=1 AND v.purpose IN ('main','thumb')",
    )
    .bind(v)
    .fetch_one(&app.db)
    .await?;
    if !d.selected(&purpose, &mime) || app.backup.paused() || !Arc::ptr_eq(&cfg, &app.cdn.current())
    {
        return Err(denied());
    }
    reply(size as u64, &[])
}
