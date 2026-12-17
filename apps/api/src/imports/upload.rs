use crate::auth::User;
use crate::http::error::{Error, Reply, Success, bad, conflict, expired, ok};
use crate::objects::{new_file, published, stage};
use crate::state::{App, id};
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use futures_util::StreamExt;
use sqlx::Row;

pub(super) fn detect(b: &[u8]) -> Option<(&'static str, &'static str)> {
    if b.starts_with(b"%PDF-") {
        Some(("pdf", "application/pdf"))
    } else if b.starts_with(b"\xff\xd8\xff") {
        Some(("image", "image/jpeg"))
    } else if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(("image", "image/png"))
    } else if b.starts_with(b"GIF8") {
        Some(("image", "image/gif"))
    } else if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") {
        Some(("image", "image/webp"))
    } else if b.get(4..8) == Some(b"ftyp") {
        yo_media::iso_media(b)
    } else if b.starts_with(b"\x1a\x45\xdf\xa3") {
        Some((
            "video",
            if b[..b.len().min(256)].windows(8).any(|w| w == b"matroska") {
                "video/x-matroska"
            } else {
                "video/webm"
            },
        ))
    } else {
        None
    }
}

#[utoipa::path(
    put,
    path = "/imports/{batch}/items/{asset}",
    operation_id = "uploadAsset",
    params(("batch" = String, Path), ("asset" = String, Path)),
    request_body(content = Vec<u8>, content_type = "application/octet-stream"),
    responses((status = 200, body = Success))
)]
pub(super) async fn upload(
    State(app): State<App>,
    u: User,
    Path((batch, a)): Path<(String, String)>,
    body: Body,
) -> Reply {
    receive(&app, super::Access::Local(&u), &batch, &a, body, None)
        .await
        .map_err(super::explain_missing(
            "导入批次或待上传文件不可用，请检查导入记录",
        ))
}
pub(super) async fn receive(
    app: &App,
    u: super::Access<'_>,
    batch: &str,
    a: &str,
    body: Body,
    root: Option<&str>,
) -> Reply {
    u.check()?;
    let asset=sqlx::query("SELECT a.kind,a.wrapped,a.original_size FROM assets a JOIN imports i ON a.batch=i.id WHERE a.id=? AND a.owner=? AND a.batch=? AND i.state='open' AND i.fnos_task IS ?").bind(a).bind(u.owner()).bind(batch).bind(u.task()).fetch_one(&app.db).await?;
    if asset.get::<Option<i64>, _>("original_size").is_some() {
        return ok();
    }
    let v = id();
    let result = write_source(app, &u, a, body, root, asset, &v).await;
    // An interrupted write can leave a journal entry. Never remove a published object.
    if result.is_err()
        && sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM staging WHERE id=?)")
            .bind(&v)
            .fetch_one(&app.db)
            .await
            .unwrap_or(false)
    {
        let _ = crate::objects::discard(app, &v).await;
    }
    result
}

async fn write_source(
    app: &App,
    u: &super::Access<'_>,
    a: &str,
    body: Body,
    root: Option<&str>,
    asset: sqlx::sqlite::SqliteRow,
    v: &str,
) -> Reply {
    let k = u.key(a, asset.get("wrapped"))?;
    let mut checked = tokio::time::Instant::now();
    let (fk, envelope) = new_file(a, v, k.as_ref())?;
    let mut writer = stage(app, v, fk).await?;
    let mut data = body.into_data_stream();
    let mut head = Vec::new();
    let mut count = 0_u64;
    let kind: &str = asset.get("kind");
    let limit = if kind == "pdf" {
        512u64 << 20
    } else if kind == "image" {
        128_u64 << 20
    } else {
        64_u64 << 30
    };
    loop {
        let next = tokio::select! {
            biased;
            _ = app.backup.wait_for_pause() => return Err(conflict("恢复期间暂停上传")),
            _ = u.stop().cancelled() => return Err(expired()),
            chunk = data.next() => chunk,
        };
        let Some(chunk) = next else { break };
        let bytes = chunk.map_err(|_| bad("文件传输中断"))?;
        u.check()?;
        if let (super::Access::Remote(p), Some(root)) = (u, root)
            && checked.elapsed().as_secs() >= 1
        {
            p.check_roots([root]).await?;
            checked = tokio::time::Instant::now();
        }
        count += bytes.len() as u64;
        if count > limit {
            return Err(Error(StatusCode::PAYLOAD_TOO_LARGE, "单个文件过大"));
        }
        if head.len() < 4096 {
            head.extend_from_slice(&bytes[..bytes.len().min(4096 - head.len())]);
        }
        writer.push(&bytes).await?;
    }
    let (_, mime) = detect(&head).filter(|(k, _)| *k == kind).ok_or(Error(
        StatusCode::UNSUPPORTED_MEDIA_TYPE,
        "暂不支持此文件格式",
    ))?;
    let mut tx = app.transaction().await?;
    u.check()?;
    sqlx::query("UPDATE assets SET original_size=? WHERE id=? AND visible=0 AND original_size IS NULL RETURNING id").bind(count as i64).bind(a).fetch_one(&mut *tx).await?;
    sqlx::query(
        "INSERT INTO variants(id,asset,purpose,mime,size,wrapped) VALUES(?,?,'source',?,?,?)",
    )
    .bind(v)
    .bind(a)
    .bind(mime)
    .bind(count as i64)
    .bind(envelope)
    .execute(&mut *tx)
    .await?;
    let digest = writer.checksum();
    writer.finish().await?;
    sqlx::query("INSERT INTO integrity VALUES(?,?)")
        .bind(v)
        .bind(digest)
        .execute(&mut *tx)
        .await?;
    u.check()?;
    published(&mut tx, v).await?;
    tx.commit().await?;
    ok()
}
