use super::access::{access, allowed};
use crate::auth::User;
use crate::http::error::Result;
use crate::http::range as range_headers;
use crate::objects::file_key;
use crate::state::App;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, header};
use axum::response::Response;
use axum::{
    body::{Body, Bytes},
    http::Method,
};
use sqlx::Row;
use yo_domain::Span;

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
#[derive(serde::Deserialize)]
pub(super) struct VariantQuery {
    grant: Option<String>,
    reading: Option<u32>,
}

type Readers = Arc<Mutex<HashMap<String, usize>>>;
pub(super) struct Lease(Readers, String);
impl Lease {
    pub(super) fn acquire(readers: &Readers, id: &str) -> Self {
        *readers.lock().unwrap().entry(id.to_owned()).or_default() += 1;
        Self(readers.clone(), id.to_owned())
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let mut map = self.0.lock().unwrap();
        if let Some(n) = map.get_mut(&self.1) {
            *n -= 1;
            if *n == 0 {
                map.remove(&self.1);
            }
        }
    }
}

#[utoipa::path(
    get,
    path = "/assets/{id}/variants/{version}",
    operation_id = "variant",
    params(
        ("id" = String, Path),
        ("version" = String, Path),
        ("grant" = Option<String>, Query),
        ("reading" = Option<u32>, Query, description = "Use 960 for an optional reading preview on full GET requests. Falls back to the main file."),
        ("Range" = Option<String>, Header)
    ),
    responses(
        (
            status = 200,
            content((Vec<u8> = "image/*"), (Vec<u8> = "video/*"), (Vec<u8> = "application/pdf")),
            headers(("Accept-Ranges" = String), ("Content-Length" = u64))
        ),
        (
            status = 206,
            content((Vec<u8> = "image/*"), (Vec<u8> = "video/*"), (Vec<u8> = "application/pdf")),
            headers(("Content-Range" = String), ("Accept-Ranges" = String), ("Content-Length" = u64))
        ),
        (status = 416, description = "范围无效", headers(("Content-Range" = String)))
    )
)]
pub(super) async fn download(
    State(app): State<App>,
    u: User,
    Path((a, v)): Path<(String, String)>,
    Query(q): Query<VariantQuery>,
    method: Method,
    h: HeaderMap,
) -> Result<Response> {
    let gate = app.gate.lock().await;
    let k = access(&app, &u, &a, q.grant.as_deref()).await?;
    let lease = Lease::acquire(&app.readers, &v);
    let r=sqlx::query("SELECT mime,size,wrapped,purpose,(SELECT digest FROM integrity WHERE id=variants.id) digest FROM variants WHERE id=? AND asset=? AND verified=1 AND purpose IN ('main','thumb')").bind(&v).bind(&a).fetch_one(&app.db).await?;
    // Only whole-image reads opt in. Playback, ZIP and range downloads
    // keep their original length, version, MIME type and byte offsets.
    let reading = q.reading == Some(960)
        && method == Method::GET
        && !h.contains_key(header::RANGE)
        && r.get::<&str, _>("purpose") == "main"
        && r.get::<&str, _>("mime").starts_with("image/");
    let cached = if reading {
        sqlx::query(
            "SELECT v.id,v.size,v.wrapped,i.digest FROM variants v
            LEFT JOIN integrity i ON i.id=v.id
            WHERE v.asset=? AND v.purpose='reader960' AND v.verified=1 AND v.mime='image/webp'",
        )
        .bind(&a)
        .fetch_optional(&app.db)
        .await?
    } else {
        None
    };
    let cached_lease = cached
        .as_ref()
        .map(|entry| Lease::acquire(&app.readers, entry.get("id")));
    drop(gate);
    app.media_activity.record(1);
    if let Some(entry) = &cached {
        let id: &str = entry.get("id");
        let size = entry.get::<i64, _>("size") as u64;
        if let Some(digest) = entry.get::<Option<&[u8]>, _>("digest")
            && let Ok(key) = file_key(&a, id, k.as_ref(), entry.get("wrapped"))
            && let Ok(data) =
                crate::objects::read_preview(&app, &u, id, key, size, Some(digest)).await
        {
            allowed(&app, &u, &a, q.grant.as_deref()).await?;
            if app.backup.paused() {
                return Err(crate::http::error::missing());
            }
            return Ok(Response::builder()
                .header(header::CONTENT_TYPE, "image/webp")
                .header(header::CONTENT_LENGTH, data.len())
                .body(Body::from(data))
                .unwrap());
        }
        u.check()?;
    }
    drop(cached_lease);
    if reading && q.grant.is_none() && r.get::<&str, _>("mime") == "image/jpeg" {
        crate::jobs::fill_reading(&app, &u, &a, &v, k.clone(), cached.map(|row| row.get("id")));
    }
    let length = r.get::<i64, _>("size") as u64;
    let fk = file_key(&a, &v, k.as_ref(), r.get("wrapped"))?;
    // Only immutable, owner-only previews may be revalidated. Never bypass
    // the session, ownership, key and current variant checks above.
    let preview = q.grant.is_none()
        && !h.contains_key(header::RANGE)
        && matches!(r.get::<&str, _>("purpose"), "thumb")
        && r.get::<&str, _>("mime").starts_with("image/");
    let etag = format!("\"{v}\"");
    if preview
        && h.get_all(header::IF_NONE_MATCH)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .flat_map(|value| value.split(','))
            .map(str::trim)
            .any(|tag| tag == "*" || tag.trim_start_matches("W/") == etag)
    {
        return Ok(Response::builder()
            .status(axum::http::StatusCode::NOT_MODIFIED)
            .extension(super::PrivatePreview)
            .header(header::ETAG, etag)
            .body(Body::empty())
            .unwrap());
    }
    let range = h
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .filter(|s| !s.contains(',') && method != Method::HEAD);
    let Some(span) = Span::parse(range, length) else {
        return Ok(range_headers::unsatisfied(length));
    };
    let response = range_headers::headers(span, length, range.is_some())
        .header(header::CONTENT_TYPE, r.get::<String, _>("mime"));
    let response = if preview {
        response
            .extension(super::PrivatePreview)
            .header(header::ETAG, etag)
    } else {
        response
    };
    let body = if r.get::<&str, _>("purpose") == "thumb" {
        let data = crate::objects::read_preview(&app, &u, &v, fk, length, r.get("digest")).await?;
        allowed(&app, &u, &a, q.grant.as_deref()).await?;
        if app.backup.paused() {
            return Err(crate::http::error::missing());
        }
        if method == Method::HEAD {
            Body::empty()
        } else {
            Body::from(Bytes::from(data).slice(span.start as usize..=span.end as usize))
        }
    } else {
        let reader = app.store.read(&v, fk, length).await?;
        if method == Method::HEAD {
            return Ok(response.body(Body::empty()).unwrap());
        }
        Body::from_stream(guarded(reader, span, lease, async move || {
            !app.backup.paused() && allowed(&app, &u, &a, q.grant.as_deref()).await.is_ok()
        }))
    };
    Ok(response.body(body).unwrap())
}

// 每个分块读取前后都检查权限。连接断开时由响应流释放占用。
fn guarded(
    mut reader: yo_storage::Reader,
    span: Span,
    lease: Lease,
    mut permitted: impl AsyncFnMut() -> bool,
) -> impl futures_util::Stream<Item = std::io::Result<Bytes>> {
    async_stream::stream! {
       let _lease=lease;
       let mut pos=span.start;
       while pos<=span.end && permitted().await{
           let part=match reader.part(pos,span.end).await{
               Ok(data)=>data,
               Err(_)=>{yield Err(std::io::Error::other("媒体完整性检查失败"));break}
           };
           if !permitted().await{break}
           pos+=part.len() as u64;
           yield Ok(Bytes::from(part));
       }
    }
}

#[tokio::test]
async fn revocation_and_disconnect_release_readers() {
    use futures_util::StreamExt;
    let dir = tempfile::tempdir().unwrap();
    let store = yo_storage::Store::init(dir.path()).await.unwrap();
    let id = crate::state::id();
    let mut writer = store.write(&id, None).await.unwrap();
    writer.push(&vec![1; yo_storage::BLOCK + 1]).await.unwrap();
    let length = writer.finish().await.unwrap();
    let span = Span::parse(None, length).unwrap();
    let readers = Readers::default();
    let mut checks = 0;
    let mut stream = Box::pin(guarded(
        store.read(&id, None, length).await.unwrap(),
        span,
        Lease::acquire(&readers, &id),
        async || {
            checks += 1;
            checks < 4
        },
    ));
    assert_eq!(
        stream.next().await.unwrap().unwrap().len(),
        yo_storage::BLOCK
    );
    assert_eq!(readers.lock().unwrap().get(&id), Some(&1));
    assert!(stream.next().await.is_none());
    assert!(readers.lock().unwrap().is_empty());
    let mut stream = Box::pin(guarded(
        store.read(&id, None, length).await.unwrap(),
        span,
        Lease::acquire(&readers, &id),
        async || true,
    ));
    assert!(stream.next().await.unwrap().is_ok());
    drop(stream);
    assert!(readers.lock().unwrap().is_empty());
}
