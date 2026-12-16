use axum::{
    Router,
    body::Body,
    http::{HeaderMap, Method, StatusCode, Uri},
    response::Response,
    routing::get,
};
use sha2::{Digest, Sha256};
use std::{io::SeekFrom, path::PathBuf, sync::Arc};
use tokio::{
    io::{AsyncReadExt, AsyncSeekExt},
    sync::Semaphore,
    time::{Duration, timeout},
};
use tokio_util::io::ReaderStream;
use uuid::Uuid;
const BLOCK: u64 = 1 << 20;
fn span(size: u64, blocks: u64, index: u64) -> Option<(u64, u64, u64)> {
    if !(1..=64 << 30).contains(&size) || !matches!(blocks, 1 | 2 | 4 | 8 | 16) {
        return None;
    }
    let first = index.checked_mul(blocks)?;
    let chunks = size.div_ceil(BLOCK);
    if first >= chunks {
        return None;
    }
    let offset = first * (BLOCK + 40);
    let disk = size + chunks * 40 + 56;
    Some((
        disk,
        offset,
        (disk - 56 - offset).min(blocks * (BLOCK + 40)),
    ))
}
#[derive(Clone)]
struct Origin {
    dir: PathBuf,
    lookup: Arc<Lookup>,
    slots: Arc<Semaphore>,
}

type Reply = futures_util::future::BoxFuture<'static, Option<Vec<u8>>>;
type Lookup = dyn Fn(Vec<u8>) -> Reply + Send + Sync;
pub(crate) fn router(
    dir: PathBuf,
    lookup: impl Fn(Vec<u8>) -> Reply + Send + Sync + 'static,
) -> Router {
    let state = Origin {
        dir,
        lookup: Arc::new(lookup),
        slots: Arc::new(Semaphore::new(48)),
    };
    Router::new()
        .route("/media/v1/{ns}/{blocks}/{version}/{segment}", get(serve))
        .with_state(state)
        .layer(axum::middleware::from_fn(errors))
}
async fn errors(req: axum::extract::Request, next: axum::middleware::Next) -> Response {
    let mut response = next.run(req).await;
    if !response.status().is_success() {
        response
            .headers_mut()
            .insert("cache-control", "no-store".parse().unwrap());
    }
    response
}
async fn serve(
    axum::extract::State(state): axum::extract::State<Origin>,
    uri: Uri,
    method: Method,
    h: HeaderMap,
) -> Result<Response, StatusCode> {
    if h.contains_key("range") {
        return Err(StatusCode::RANGE_NOT_SATISFIABLE);
    }
    let permit = state
        .slots
        .try_acquire_owned()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let path = uri.path();
    let parts: Vec<_> = path.split('/').collect();
    let [_, _, _, ns, n, v, i] = parts.as_slice() else {
        return Err(StatusCode::NOT_FOUND);
    };
    let invalid = StatusCode::NOT_FOUND;
    let version = Uuid::parse_str(v).map_err(|_| invalid)?;
    let blocks = n.parse::<u64>().map_err(|_| invalid)?;
    let index = i
        .strip_suffix(".bin")
        .and_then(|s| s.parse::<u64>().ok())
        .ok_or(invalid)?;
    if path != format!("/media/v1/{ns}/{blocks}/{version}/{index}.bin")
        || !Uuid::parse_str(ns).is_ok_and(|s| s.to_string() == **ns)
    {
        return Err(invalid);
    }
    let headers: Vec<_> = h
        .iter()
        .filter(|(k, _)| k.as_str().starts_with("yochacha-") || k.as_str().starts_with("x-cdn-"))
        .take(8)
        .map(|(k, v)| (k.as_str(), <[u8; 32]>::from(Sha256::digest(v.as_bytes()))))
        .collect();
    if headers.is_empty() {
        return Err(StatusCode::FORBIDDEN);
    }
    let (generation, size, days, probe): (String, u64, u64, Vec<u8>) =
        timeout(Duration::from_secs(4), async {
            let data = (state.lookup)(serde_json::to_vec(&(path, headers)).ok()?).await?;
            serde_json::from_slice(&data).ok()
        })
        .await
        .ok()
        .flatten()
        .ok_or(StatusCode::FORBIDDEN)?;
    let (length, body) = if !probe.is_empty() {
        (probe.len() as u64, Body::from(probe))
    } else {
        let (disk, offset, len) = span(size, blocks, index).ok_or(invalid)?;
        // 逐层固定目录描述符，拒绝代际目录和对象符号链接。FIFO 也不能阻塞读取线程。
        #[cfg(windows)]
        let mut file = {
            let mut path = state.dir;
            if generation != "base" {
                path.push(format!(
                    "library-{}",
                    Uuid::parse_str(&generation).map_err(|_| invalid)?
                ));
            }
            yo_storage::Store::existing(&path)
                .await
                .map_err(|_| invalid)?
                .open_raw(&version.to_string())
                .await
                .map_err(|_| invalid)?
        };
        #[cfg(unix)]
        let mut file = tokio::task::spawn_blocking(move || {
            use rustix::fs::{Mode, OFlags, open, openat};
            let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK;
            let mut dir = open(state.dir, flags | OFlags::DIRECTORY, Mode::empty()).ok()?;
            if generation != "base" {
                let name = format!("library-{}", Uuid::parse_str(&generation).ok()?);
                dir = openat(&dir, name, flags | OFlags::DIRECTORY, Mode::empty()).ok()?;
            }
            let file = yo_storage::open_object(&dir.into(), version).ok()?;
            Some(tokio::fs::File::from_std(file))
        })
        .await
        .ok()
        .flatten()
        .ok_or(invalid)?;
        let meta = file.metadata().await.map_err(|_| invalid)?;
        if !meta.is_file() || meta.len() != disk {
            return Err(invalid);
        }
        file.seek(SeekFrom::Start(offset))
            .await
            .map_err(|_| invalid)?;
        let stream = ReaderStream::with_capacity(file.take(len), 65536);
        let stream = futures_util::StreamExt::map(stream, move |item| {
            let _ = &permit;
            item
        });
        (len, Body::from_stream(stream))
    };
    Response::builder()
        .header("content-type", "application/octet-stream")
        .header("content-length", length)
        .header("etag", format!("\"{:x}\"", Sha256::digest(path.as_bytes())))
        .header(
            "cache-control",
            format!(
                "public, max-age=0, s-maxage={}, no-transform, must-revalidate",
                days * 86400
            ),
        )
        .header("x-content-type-options", "nosniff")
        .body(if method == Method::HEAD {
            Body::empty()
        } else {
            body
        })
        .map_err(|_| invalid)
}
#[test]
fn bounds() {
    for b in [1, 2, 4, 8, 16] {
        for size in [
            1,
            BLOCK - 1,
            BLOCK,
            BLOCK + 1,
            4 * BLOCK,
            17 * BLOCK + 3,
            64 << 30,
        ] {
            let mut pos = 0;
            for i in 0..size.div_ceil(BLOCK * b) {
                let (disk, offset, len) = span(size, b, i).unwrap();
                assert_eq!(offset, pos);
                pos += len;
                assert!(pos <= disk - 56);
            }
            assert_eq!(pos, size + size.div_ceil(BLOCK) * 40);
            assert!(span(size, b, size.div_ceil(BLOCK * b)).is_none());
            assert!(span(size, b, u64::MAX).is_none())
        }
    }
    assert!(span(u64::MAX, 1, 0).is_none());
}
