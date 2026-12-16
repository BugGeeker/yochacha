use crate::backup::Control;
use crate::backup::archive::{Manifest, Reader};
use crate::backup::{busy, free, invalid, uuid, verify};
use crate::http::error::{Id, Reply, Result, Success, bad, conflict, denied, ok};
use crate::state::App;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use futures_util::TryStreamExt;
use serde::Deserialize;
use sqlx::Row;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use std::sync::atomic::Ordering;
use tokio::fs;
use tokio::fs::File;
use zeroize::Zeroizing;

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PreviewRequest {
    source: String,
    server: bool,
    backup_password: Option<String>,
    password: String,
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Start {
    password: String,
    backup_password: Option<String>,
    admin: String,
    admin_password: String,
    confirm: bool,
}

#[derive(Deserialize, utoipa::ToSchema)]
pub struct Remove {
    password: String,
    confirm: String,
}

async fn source(
    c: &Control,
    owner: &str,
    name: &str,
    server: bool,
    password: Option<String>,
) -> Result<Reader> {
    uuid(name)?;
    let path = if server {
        c.formal.join(format!("{name}.ycb"))
    } else {
        let row = c.task(owner, name).await?;
        if row.get::<&str, _>("kind") != "upload" || row.get::<&str, _>("phase") != "ready" {
            return Err(conflict("上传尚未完成"));
        }
        c.file(name)
    };
    if !fs::symlink_metadata(&path).await?.is_file() {
        return Err(invalid());
    }
    let mut opts = File::options();
    opts.read(true);
    #[cfg(unix)]
    opts.custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32);
    Reader::open(opts.open(path).await?, password.map(Zeroizing::new)).await
}

fn deficit(c: &Control, m: &Manifest) -> Result<u64> {
    let data = free(&c.root)?;
    let media = free(&c.objects)?;
    let db = m.db.saturating_add(8 << 20);
    let objects = m.media.saturating_add(
        m.files
            .saturating_add(m.files.min(yo_storage::PREFIX_DIRS))
            .saturating_mul(4096),
    );
    #[cfg(unix)]
    let same = {
        use std::os::unix::fs::MetadataExt;
        c.root.metadata()?.dev() == c.objects.metadata()?.dev()
    };
    #[cfg(not(unix))]
    let same = true;
    Ok(if same {
        db.saturating_add(objects).saturating_sub(data)
    } else {
        db.saturating_sub(data)
            .saturating_add(objects.saturating_sub(media))
    })
}

#[utoipa::path(
    post,
    path = "/admin/restores/preview",
    operation_id = "previewRestore",
    request_body = PreviewRequest,
    responses((status = 200, body = Preview))
)]
pub async fn preview(
    State(app): State<App>,
    h: HeaderMap,
    Json(req): Json<PreviewRequest>,
) -> Reply<Preview> {
    let owner = verify(&app, &h, req.password).await?;
    let c = &app.backup;
    let _guard = c.leases.try_read().map_err(|_| busy())?;
    let reader = source(c, &owner, &req.source, req.server, req.backup_password).await?;
    let m = reader.manifest;
    let task = c.new_task(&owner, "restore", "preview").await?;
    let binding = serde_json::to_string(&(req.source, req.server, &m)).map_err(|_| invalid())?;
    sqlx::query("UPDATE tasks SET source=? WHERE id=?")
        .bind(binding)
        .bind(&task)
        .execute(&c.db)
        .await?;
    Ok(Json(Preview {
        id: task,
        shortfall: deficit(c, &m)?,
        manifest: m,
    }))
}

#[utoipa::path(
    post,
    path = "/admin/restores/{id}/start",
    operation_id = "startRestore",
    params(("id" = String, Path)),
    request_body = Start,
    responses((status = 200, body = Id))
)]
pub async fn start(
    State(app): State<App>,
    h: HeaderMap,
    Path(task): Path<String>,
    Json(req): Json<Start>,
) -> Reply<Id> {
    if !req.confirm {
        return Err(bad("请确认恢复整库"));
    }
    let owner = verify(&app, &h, req.password).await?;
    let c = app.backup.clone();
    let _guard = c.operation.clone().try_lock_owned().map_err(|_| busy())?;
    let _lease = c.leases.clone().try_write_owned().map_err(|_| busy())?;
    let row = c.task(&owner, &task).await?;
    if row.get::<&str, _>("phase") != "preview" || row.get::<&str, _>("kind") != "restore" {
        return Err(busy());
    }
    let (name, server, expected): (String, bool, Manifest) =
        serde_json::from_str(row.try_get("source")?).map_err(|_| invalid())?;
    let reader = source(&c, &owner, &name, server, req.backup_password).await?;
    if reader.manifest != expected {
        return Err(conflict("备份来源已变化，请重新检查"));
    }
    if deficit(&c, &expected)? > 0 {
        return Err(bad("恢复所需空间不足"));
    }
    c.progress(&task, "maintenance", 0, expected.total()?)
        .await?;
    c.maintenance.store(true, Ordering::SeqCst);
    let result = Json(Id { id: task.clone() });
    let candidate = Candidate {
        reader,
        admin: req.admin,
        password: Zeroizing::new(req.admin_password),
    };
    let rt = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || {
        let (_guard, _lease) = (_guard, _lease);
        rt.block_on(candidate.restore(app, h, owner, task))
    });
    Ok(result)
}

#[utoipa::path(
    post,
    path = "/admin/libraries/{id}/remove",
    operation_id = "removeLibrary",
    params(("id" = String, Path)),
    request_body = Remove,
    responses((status = 200, body = Success))
)]
pub async fn remove(
    State(app): State<App>,
    h: HeaderMap,
    Path(g): Path<String>,
    Json(req): Json<Remove>,
) -> Reply {
    let owner = verify(&app, &h, req.password).await?;
    let c = &app.backup;
    let _guard = c.operation.try_lock().map_err(|_| busy())?;
    if owner.starts_with("setup:") || g == c.generation || req.confirm != g {
        return Err(denied());
    }
    sqlx::query("SELECT id FROM libraries WHERE state='old' AND id=?")
        .bind(&g)
        .fetch_one(&c.db)
        .await?;
    erase_library(c, &g).await?;
    sqlx::query("DELETE FROM libraries WHERE id=? AND state='old'")
        .bind(&g)
        .execute(&c.db)
        .await?;
    ok()
}

pub(super) async fn erase_library(c: &Control, g: &str) -> Result<()> {
    if g == c.generation {
        return Err(denied());
    }
    if g == "base" {
        // 旧布局与控制库共用根目录，只删除旧库明确登记的对象。
        let dbfile = c.root.join("library.sqlite");
        if fs::try_exists(&dbfile).await? {
            if !fs::symlink_metadata(&dbfile).await?.is_file() {
                return Err(invalid());
            }
            let db = SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(
                    SqliteConnectOptions::new()
                        .filename(&dbfile)
                        .read_only(true),
                )
                .await?;
            let version: i64 = sqlx::query_scalar("PRAGMA user_version")
                .fetch_one(&db)
                .await?;
            let objects = if version < 7 {
                "SELECT id FROM variants UNION SELECT id FROM staging UNION SELECT original FROM cleanup_tasks ORDER BY 1"
            } else {
                "SELECT id FROM variants UNION SELECT id FROM staging ORDER BY 1"
            };
            let media = yo_storage::Store::existing(&c.objects).await?;
            let mut ids = sqlx::query_scalar::<_, String>(objects).fetch(&db);
            let mut batch = Vec::new();
            while let Some(name) = ids.try_next().await? {
                batch.push(uuid(&name)?);
                if batch.len() == 64 {
                    media.retire_batch(std::mem::take(&mut batch)).await?;
                }
            }
            if !batch.is_empty() {
                media.retire_batch(batch).await?;
            }
            drop(ids);
            db.close().await;
            crate::backup::sync_dir(&c.objects).await?;
            for name in ["library.sqlite-shm", "library.sqlite-wal", "library.sqlite"] {
                let path = c.root.join(name);
                if fs::try_exists(&path).await? {
                    fs::remove_file(path).await?
                }
            }
        }
    } else {
        discard(c, g).await?
    }
    Ok(())
}

mod recovery;
mod switch;
mod validation;
use recovery::discard;

pub(crate) use recovery::{recover, snapshots};
use switch::Candidate;
use validation::validate;

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct Preview {
    id: String,
    manifest: Manifest,
    shortfall: u64,
}
