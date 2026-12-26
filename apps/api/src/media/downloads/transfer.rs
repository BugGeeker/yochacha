use super::{
    Entry, Manifest,
    zip::{Data, Layout},
};
use crate::{
    auth::User,
    http::{
        error::{Result, missing},
        range,
    },
    media::{
        access::{access, allowed},
        stream::Lease,
    },
    objects::file_key,
    state::{App, now},
};
use axum::{
    body::{Body, Bytes},
    extract::{Path, State},
    http::{HeaderMap, Method, header},
    response::Response,
};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::{collections::HashMap, time::Duration};
use tokio::time::{Instant, timeout_at};
use yo_domain::Span;

struct Access<'a> {
    app: &'a App,
    user: &'a User,
    collection: &'a str,
    grant: Option<&'a str>,
}
impl Access<'_> {
    async fn check(&self, f: &Entry) -> Result<()> {
        if self.app.backup.paused() {
            return Err(missing());
        }
        allowed(self.app, self.user, &f.asset, self.grant).await
    }
    async fn check_directory(&self, manifest: &Manifest) -> Result<()> {
        if self.grant.is_some() {
            let current = versions(self.app, self.collection).await?;
            if !manifest.files.iter().all(|f| {
                current
                    .get(&f.asset)
                    .is_some_and(|(id, size, _)| *id == f.version && *size == f.size)
            }) {
                return Err(missing());
            }
        }
        self.check(manifest.files.first().ok_or_else(missing)?)
            .await
    }

    async fn open(&self, f: &Entry) -> Result<(Lease, yo_storage::Reader)> {
        let _gate = self.app.gate.lock().await;
        let key = access(self.app, self.user, &f.asset, self.grant).await?;
        let wrapped:Option<Vec<u8>>=sqlx::query_scalar("SELECT v.wrapped FROM variants v JOIN collection_items i ON i.asset=v.asset
            WHERE i.collection=? AND v.asset=? AND v.id=? AND v.purpose='main' AND v.verified=1 AND v.size=?")
            .bind(self.collection).bind(&f.asset).bind(&f.version).bind(f.size as i64)
            .fetch_one(&self.app.db).await?;
        let lease = Lease::acquire(&self.app.readers, &f.version);
        drop(_gate);
        let key = file_key(&f.asset, &f.version, key.as_ref(), wrapped)?;
        let reader = self.app.store.read(&f.version, key, f.size).await?;
        Ok((lease, reader))
    }
}

async fn versions(app: &App, cid: &str) -> Result<HashMap<String, (String, u64, Option<u32>)>> {
    let rows = sqlx::query(
        "SELECT v.asset,v.id,v.size,z.crc FROM collection_items i
        JOIN assets a ON a.id=i.asset AND a.visible=1 JOIN variants v ON v.asset=a.id
        LEFT JOIN zip_crc z ON z.version=v.id
        WHERE i.collection=? AND v.verified=1 AND v.purpose='main'",
    )
    .bind(cid)
    .fetch_all(&app.db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            (
                r.get("asset"),
                (
                    r.get("id"),
                    r.get::<i64, _>("size") as u64,
                    r.get::<Option<i64>, _>("crc").map(|c| c as u32),
                ),
            )
        })
        .collect())
}

// Older libraries have no ZIP checksums. Keep only the incremental hashes
// and offset between short requests, never a key, file handle or session.
// A version is immutable. A later request must still reopen it with its own
// current permissions before continuing from the checkpoint.
struct Checkpoint {
    offset: u64,
    crc: crc32fast::Hasher,
    sha: ring::digest::Context,
    touched: Instant,
}

#[derive(Default)]
pub(crate) struct Backfill(tokio::sync::Mutex<HashMap<String, Checkpoint>>);

pub(super) async fn prepare(
    app: &App,
    user: &User,
    collection: &str,
    grant: Option<&str>,
    m: &Manifest,
) -> Result<Option<u64>> {
    let scope = Access {
        app,
        user,
        collection,
        grant,
    };
    let versions = versions(app, collection).await?;
    let deadline = Instant::now() + Duration::from_secs(6);
    let mut budget = 512 * 1024 * 1024u64;
    let mut prepared = 0;
    for f in &m.files {
        let (v, size, crc) = versions.get(&f.asset).ok_or_else(missing)?;
        if *v != f.version || *size != f.size {
            return Err(super::changed());
        }
        if crc.is_some() {
            prepared += size;
            continue;
        }
        // Serialize missing-checksum work, including concurrent downloads of
        // the same video. Recheck the cache after waiting for another reader.
        let Ok(mut cache) = timeout_at(deadline, app.zip_backfill.0.lock()).await else {
            return Ok(Some(prepared));
        };
        if budget == 0 || Instant::now() >= deadline {
            return Ok(Some(prepared));
        }
        if sqlx::query("SELECT 1 FROM zip_crc WHERE version=?")
            .bind(v)
            .fetch_optional(&app.db)
            .await?
            .is_some()
        {
            prepared += size;
            continue;
        }
        let (_lease, mut reader) = scope.open(f).await?;
        cache.retain(|_, h| h.touched.elapsed() < Duration::from_secs(600));
        let mut h = cache.remove(v).unwrap_or_else(|| Checkpoint {
            offset: 0,
            crc: crc32fast::Hasher::new(),
            sha: ring::digest::Context::new(&ring::digest::SHA256),
            touched: Instant::now(),
        });
        while h.offset < f.size {
            scope.check(f).await?;
            let part = reader.part(h.offset, f.size - 1).await?;
            h.crc.update(&part);
            h.sha.update(&part);
            h.offset += part.len() as u64;
            budget = budget.saturating_sub(part.len() as u64);
            if h.offset < f.size && (budget == 0 || Instant::now() >= deadline) {
                scope.check(f).await?;
                prepared += h.offset;
                h.touched = Instant::now();
                cache.insert(v.clone(), h);
                return Ok(Some(prepared));
            }
        }
        scope.check(f).await?;
        let digest = sqlx::query_scalar::<_, Vec<u8>>("SELECT digest FROM integrity WHERE id=?")
            .bind(v)
            .fetch_optional(&app.db)
            .await?;
        if digest.is_some_and(|d| d != h.sha.finish().as_ref()) {
            return Err(yo_storage::Error::Invalid.into());
        }
        let crc = i64::from(h.crc.finalize());
        let mut tx = app.transaction().await?;
        sqlx::query("INSERT OR IGNORE INTO zip_crc(version,crc) VALUES(?,?)")
            .bind(v)
            .bind(crc)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        prepared += size;
    }
    // Preflight once, after all checksum work, not on every continuation.
    for f in &m.files {
        user.check()?;
        app.store
            .check_size(&f.version, user.encrypted, f.size)
            .await?;
    }
    Ok(None)
}

#[utoipa::path(get,path="/collections/{id}/downloads/{downloadId}",operation_id="collectionArchive",
 params(("id"=String,Path),("downloadId"=String,Path),("Range"=Option<String>,Header),("If-Range"=Option<String>,Header)),
 responses(
 (status=200,content((Vec<u8>="application/zip")),headers(("Accept-Ranges"=String),("Content-Length"=u64),("ETag"=String))),
 (status=206,content((Vec<u8>="application/zip")),headers(("Content-Range"=String),("Content-Length"=u64),("ETag"=String))),
 (status=416,description="范围无效",headers(("Content-Range"=String)))))]
pub(super) async fn download(
    State(app): State<App>,
    user: User,
    Path((cid, id)): Path<(String, String)>,
    method: Method,
    h: HeaderMap,
) -> Result<Response> {
    let (json,grant):(String,Option<String>)=sqlx::query_as(
        "SELECT d.manifest,d.grant_id FROM zip_downloads d JOIN collections c ON c.id=d.collection
         WHERE d.account=?1 AND d.collection=?2 AND d.id=?3 AND d.expires>?4 AND
         ((d.grant_id IS NULL AND c.owner=?1) OR EXISTS(SELECT 1 FROM shares s WHERE s.collection=?2 AND s.id=d.grant_id AND s.recipient=?1))")
        .bind(&user.id).bind(&cid).bind(&id).bind(now()).fetch_one(&app.db).await?;
    let mut m: Manifest = serde_json::from_str(&json).map_err(|_| missing())?;
    let current = versions(&app, &cid).await?;
    let mut hash = Sha256::new();
    hash.update(b"zip-store-v1");
    hash.update(json.as_bytes());
    for f in &mut m.files {
        let (v, size, crc) = current.get(&f.asset).ok_or_else(missing)?;
        if *v != f.version || *size != f.size {
            return Err(missing());
        }
        f.crc = crc.ok_or_else(missing)?;
        hash.update(f.crc.to_le_bytes());
    }
    user.check()?;
    let layout = Layout::build(&m.files)?;
    let etag = format!("\"{:x}\"", hash.finalize());
    let requested = h
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .filter(|s| {
            method != Method::HEAD
                && !s.contains(',')
                && h.get(header::IF_RANGE).is_none_or(|v| v == etag.as_str())
        });
    let Some(span) = Span::parse(requested, layout.length) else {
        return Ok(range::unsatisfied(layout.length));
    };
    let name = utf8_percent_encode(&m.name, NON_ALPHANUMERIC);
    let response = range::headers(span, layout.length, requested.is_some())
        .header(header::CONTENT_TYPE, "application/zip")
        .header(header::ETAG, etag)
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"collection.zip\"; filename*=UTF-8''{name}"),
        );
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        Body::from_stream(stream(app, user, cid, grant, m, layout, span))
    };
    Ok(response.body(body).unwrap())
}

fn stream(
    app: App,
    user: User,
    collection: String,
    grant: Option<String>,
    m: Manifest,
    layout: Layout,
    span: Span,
) -> impl futures_util::Stream<Item = std::io::Result<Bytes>> {
    async_stream::try_stream! {
        let scope = Access {
            app: &app,
            user: &user,
            collection: &collection,
            grant: grant.as_deref(),
        };
        let mut parts = layout.parts.into_iter().peekable();
        while let Some(part) = parts.next() {
            if part.offset > span.end {
                break;
            }
            let next = parts.peek().map_or(layout.length, |p| p.offset);
            if next <= span.start {
                continue;
            }
            let mut start = span.start.saturating_sub(part.offset);
            let end = span.end.min(next - 1) - part.offset;
            match part.data {
                Data::Bytes(bytes) => {
                    // Headers and the central directory also expose filenames.
                    match parts.peek().map(|p| &p.data) {
                        Some(Data::File(i)) => scope.check(&m.files[*i]).await,
                        _ => scope.check_directory(&m).await,
                    }.map_err(|_| interrupted())?;
                    yield Bytes::from(bytes).slice(start as usize..=end as usize);
                }
                Data::File(i) => {
                    let f = &m.files[i];
                    let (_lease, mut reader) = scope.open(f).await.map_err(|_| interrupted())?;
                    while start <= end {
                        scope.check(f).await.map_err(|_| interrupted())?;
                        let data = reader.part(start, end).await.map_err(|_| interrupted())?;
                        scope.check(f).await.map_err(|_| interrupted())?;
                        start += data.len() as u64;
                        yield Bytes::from(data);
                    }
                }
            }
        }
    }
}

fn interrupted() -> std::io::Error {
    std::io::Error::other("下载中断")
}
