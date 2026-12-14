use crate::backup::{actor, busy, free, invalid, sync_dir, verify};
use crate::http::error::{Reply, Success, bad, conflict, missing, ok};
use crate::state::{App, now};
use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use sqlx::Row;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};

pub const CHUNK: usize = 4 << 20;
#[derive(Deserialize, utoipa::ToSchema)]
pub struct UploadRequest {
    size: u64,
    identity: String,
    resume: Option<String>,
    password: String,
}

fn valid(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn digest(b: &[u8]) -> String {
    format!("{:x}", Sha256::digest(b))
}

#[utoipa::path(
    post,
    path = "/admin/backup-uploads",
    operation_id = "startUpload",
    request_body = UploadRequest,
    responses((status = 200, body = Upload))
)]
pub async fn start(
    State(app): State<App>,
    h: HeaderMap,
    Json(req): Json<UploadRequest>,
) -> Reply<Upload> {
    let owner = verify(&app, &h, req.password).await?;
    if req.size < 37 || req.size > 1 << 50 || !valid(&req.identity) {
        return Err(invalid());
    }
    let c = &app.backup;
    let _guard = c.leases.try_write().map_err(|_| busy())?;
    let existing=sqlx::query_scalar::<_,String>("SELECT id FROM tasks WHERE library=? AND owner=? AND kind='upload' AND total=? AND identity=? AND phase IN ('upload','ready') ORDER BY updated DESC LIMIT 1")
 .bind(&c.generation).bind(&owner).bind(req.size as i64).bind(&req.identity).fetch_optional(&c.db).await?;
    if req.resume.is_some() && req.resume != existing {
        return Err(conflict("所选文件与原任务不一致，请重新选择，原进度已保留"));
    }
    let task = if let Some(t) = existing {
        t
    } else {
        if free(&c.temp)? < req.size {
            return Err(bad("临时盘可用空间不足"));
        }
        let task = c.new_task(&owner, "upload", "upload").await?;
        File::create_new(c.file(&task)).await?.sync_all().await?;
        sync_dir(&c.temp).await?;
        sqlx::query("UPDATE tasks SET identity=?,total=? WHERE id=?")
            .bind(req.identity)
            .bind(req.size as i64)
            .bind(&task)
            .execute(&c.db)
            .await?;
        task
    };
    Ok(Json(Upload {
        id: task,
        chunk_size: CHUNK,
    }))
}

async fn inspect(app: &App, h: &HeaderMap, task: &str, finish: bool) -> Reply<UploadStatus> {
    let c = &app.backup;
    let owner = actor(app, h).await?;
    let _guard = c.leases.try_write().map_err(|_| busy())?;
    let row = c.task(&owner, task).await?;
    if row.get::<&str, _>("kind") != "upload" {
        return Err(missing());
    }
    let total = row.get::<i64, _>("total") as u64;
    let mut file = File::open(c.file(task)).await?;
    let mut accepted = vec![];
    let mut done = 0;
    let mut hashes = Sha256::new();
    for (idx, expected, n) in sqlx::query_as::<_, (i64, String, i64)>(
        "SELECT idx,digest,bytes FROM blocks WHERE task=? ORDER BY idx",
    )
    .bind(task)
    .fetch_all(&c.db)
    .await?
    {
        let mut buf = vec![0; n as usize];
        file.seek(std::io::SeekFrom::Start(idx as u64 * CHUNK as u64))
            .await?;
        if file.read_exact(&mut buf).await.is_ok() && digest(&buf) == expected {
            hashes.update(expected.as_bytes());
            accepted.push(idx as u64);
            done += n as u64
        } else {
            sqlx::query("DELETE FROM blocks WHERE task=? AND idx=?")
                .bind(task)
                .bind(idx)
                .execute(&c.db)
                .await?;
        }
    }
    let full = done == total
        && file.metadata().await?.len() == total
        && format!("{:x}", hashes.finalize()) == row.get::<String, _>("identity");
    c.progress(task, if full { "ready" } else { "upload" }, done, total)
        .await?;
    if finish && !full {
        return Err(bad("分块不完整或校验失败，请重选同一文件续传"));
    }
    Ok(Json(UploadStatus {
        accepted,
        done,
        total,
        complete: full,
    }))
}

#[utoipa::path(
    get,
    path = "/admin/backup-uploads/{id}",
    operation_id = "uploadStatus",
    params(("id" = String, Path)),
    responses((status = 200, body = UploadStatus))
)]
pub async fn check(
    State(app): State<App>,
    h: HeaderMap,
    Path(task): Path<String>,
) -> Reply<UploadStatus> {
    inspect(&app, &h, &task, false).await
}

#[utoipa::path(
    post,
    path = "/admin/backup-uploads/{id}/complete",
    operation_id = "finishUpload",
    params(("id" = String, Path)),
    responses((status = 200, body = UploadStatus))
)]
pub async fn finish(
    State(app): State<App>,
    h: HeaderMap,
    Path(task): Path<String>,
) -> Reply<UploadStatus> {
    inspect(&app, &h, &task, true).await
}

#[utoipa::path(
    put,
    path = "/admin/backup-uploads/{id}/chunks/{idx}",
    operation_id = "uploadChunk",
    params(("id" = String, Path), ("idx" = u64, Path), ("X-Chunk-SHA256" = String, Header)),
    request_body(content = Vec<u8>, content_type = "application/octet-stream"),
    responses((status = 200, body = Success))
)]
pub async fn chunk(
    State(app): State<App>,
    h: HeaderMap,
    Path((task, idx)): Path<(String, u64)>,
    body: Bytes,
) -> Reply {
    let c = &app.backup;
    let owner = actor(&app, &h).await?;
    let _guard = c.leases.try_write().map_err(|_| busy())?;
    let row = c.task(&owner, &task).await?;
    if row.get::<&str, _>("kind") != "upload" || row.get::<&str, _>("phase") != "upload" {
        return Err(conflict("此上传已结束"));
    }
    let total = row.get::<i64, _>("total") as u64;
    let offset = idx
        .checked_mul(CHUNK as u64)
        .filter(|n| *n < total)
        .ok_or_else(invalid)?;
    let hash = digest(&body);
    if body.len() as u64 != (total - offset).min(CHUNK as u64)
        || h.get("x-chunk-sha256").and_then(|s| s.to_str().ok()) != Some(&hash)
    {
        return Err(bad("分块校验失败"));
    }
    if let Some(old) =
        sqlx::query_scalar::<_, String>("SELECT digest FROM blocks WHERE task=? AND idx=?")
            .bind(&task)
            .bind(idx as i64)
            .fetch_optional(&c.db)
            .await?
    {
        if old != hash {
            return Err(conflict("文件与已上传分块不一致"));
        }
        return ok();
    }
    let mut f = File::options().write(true).open(c.file(&task)).await?;
    f.seek(std::io::SeekFrom::Start(offset)).await?;
    f.write_all(&body).await?;
    f.flush().await?;
    f.sync_data().await?;
    let mut tx = c.db.begin().await?;
    sqlx::query("INSERT INTO blocks VALUES(?,?,?,?)")
        .bind(&task)
        .bind(idx as i64)
        .bind(hash)
        .bind(body.len() as i64)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE tasks SET done=done+?,updated=? WHERE id=?")
        .bind(body.len() as i64)
        .bind(now())
        .bind(&task)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    ok()
}

#[derive(serde::Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Upload {
    id: String,
    chunk_size: usize,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct UploadStatus {
    accepted: Vec<u64>,
    done: u64,
    total: u64,
    complete: bool,
}
