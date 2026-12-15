use super::{PrivatePreview, stream::Lease};
use crate::{
    auth::User,
    http::error::{Result, missing},
    objects::{asset_key, file_key, read_preview},
    state::App,
};
use axum::{
    body::Body,
    extract::{Query, State},
    http::{HeaderMap, StatusCode, header},
    response::Response,
};
use sqlx::Row;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Batch {
    versions: String,
}

// Small groups amortize request latency without introducing another stored
// format. Each WebP is prefixed with its big-endian u32 length, in URL order.
#[utoipa::path(
    get,
    path = "/assets/thumbnails",
    operation_id = "thumbnailBatch",
    params(("versions" = String, Query, description = "Two to four comma-separated owner thumbnail UUIDs, in response order.")),
    responses(
        (status = 200, content((Vec<u8> = "application/octet-stream")), description = "WebP frames prefixed with four-byte big-endian lengths."),
        (status = 304, description = "All thumbnails remain accessible and unchanged."),
        (status = 404, description = "Batch unavailable. Use individual image requests.")
    )
)]
pub(super) async fn thumbnails(
    State(app): State<App>,
    user: User,
    Query(batch): Query<Batch>,
    headers: HeaderMap,
) -> Result<Response> {
    let versions: Vec<_> = batch.versions.split(',').take(5).collect();
    if !(2..=4).contains(&versions.len())
        || versions.iter().enumerate().any(|(i, v)| {
            v.len() != 36 || uuid::Uuid::parse_str(v).is_err() || versions[..i].contains(v)
        })
    {
        return Err(missing());
    }
    let gate = app.gate.lock().await;
    // Never accept a grant or versions belonging to another account. Check
    // every membership and key before returning even a private cache hit.
    // Keep the tiny JSON array as the outer loop. Starting from the owner
    // index would scan every visible asset on a large library.
    let rows = sqlx::query(
        "SELECT v.asset,v.id,v.size,v.wrapped,a.wrapped AS secret,i.digest
         FROM json_each(?) j CROSS JOIN variants v ON v.id=j.value
         CROSS JOIN assets a ON a.id=v.asset CROSS JOIN integrity i ON i.id=v.id
         WHERE a.owner=? AND a.visible=1 AND v.purpose='thumb' AND v.verified=1
           AND v.mime='image/webp' AND v.size BETWEEN 1 AND 131072 ORDER BY j.key",
    )
    .bind(serde_json::json!(versions).to_string())
    .bind(&user.id)
    .fetch_all(&app.db)
    .await?;
    if rows.len() != versions.len() {
        return Err(missing());
    }
    let mut parts = Vec::with_capacity(rows.len());
    for r in &rows {
        let a = r.get("asset");
        let id = r.get("id");
        let key = asset_key(&user, a, r.get("secret"))?;
        let fk = file_key(a, id, key.as_ref(), r.get("wrapped"))?;
        parts.push((
            Lease::acquire(&app.readers, id),
            id,
            fk,
            r.get::<i64, _>("size") as u64,
            r.get::<&[u8], _>("digest"),
        ));
    }
    drop(gate);
    app.media_activity.record(parts.len());
    user.check()?;
    if app.backup.paused() {
        return Err(missing());
    }
    let tag = format!("\"{}\"", batch.versions);
    let response = Response::builder()
        .extension(PrivatePreview)
        .header(header::ETAG, &tag);
    if headers
        .get(header::IF_NONE_MATCH)
        .is_some_and(|v| v == tag.as_str())
    {
        return Ok(response
            .status(StatusCode::NOT_MODIFIED)
            .body(Body::empty())
            .unwrap());
    }
    let mut bytes = Vec::with_capacity(parts.iter().map(|p| p.3 as usize + 4).sum());
    for (_lease, id, key, size, digest) in parts {
        let data = read_preview(&app, &user, id, key, size, Some(digest)).await?;
        bytes.extend_from_slice(&(data.len() as u32).to_be_bytes());
        bytes.extend_from_slice(&data);
    }
    user.check()?;
    if app.backup.paused() {
        return Err(missing());
    }
    Ok(response
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_LENGTH, bytes.len())
        .body(Body::from(bytes))
        .unwrap())
}
