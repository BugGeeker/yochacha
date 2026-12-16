use super::{Control, busy, restore, sync_dir, uuid, verify};
use crate::auth::User;
use crate::bootstrap::{install, open_library};
use crate::http::error::{Id, Reply, Result, Success, bad, conflict, denied, ok};
use crate::state::{App, id, now};
use axum::{Json, extract::State, http::HeaderMap};
use std::{
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tokio::fs;
use tokio::io::AsyncReadExt;

pub(super) struct Challenge {
    session: String,
    nonce: String,
    expires: Instant,
}

#[derive(serde::Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct ResetRequest {
    password: String,
    phrase: String,
}

#[derive(serde::Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct ResetConfirmation {
    id: String,
    confirm: bool,
}

#[utoipa::path(post, path="/admin/backups/reset/prepare", operation_id="prepareReset",
    request_body=ResetRequest, responses((status=200,body=Id)))]
pub(super) async fn prepare(
    State(app): State<App>,
    u: User,
    h: HeaderMap,
    Json(req): Json<ResetRequest>,
) -> Reply<Id> {
    u.admin()?;
    // A generic fallback must never become a valid confirmation phrase.
    if Some(req.phrase.as_str()) != crate::http::language::translated("永久清空全部数据") {
        return Err(bad("确认文字不匹配"));
    }
    if verify(&app, &h, req.password).await? != u.id {
        return Err(denied());
    }
    let nonce = id();
    *app.backup.reset.lock().await = Some(Challenge {
        session: u.reset_scope(),
        nonce: nonce.clone(),
        expires: Instant::now() + Duration::from_secs(120),
    });
    Ok(Json(Id { id: nonce }))
}

#[utoipa::path(post, path="/admin/backups/reset/confirm", operation_id="confirmReset",
    request_body=ResetConfirmation, responses((status=200,body=Success)))]
pub(super) async fn confirm(
    State(app): State<App>,
    u: User,
    Json(req): Json<ResetConfirmation>,
) -> Reply {
    u.admin()?;
    let c = &app.backup;
    let operation = c.operation.clone().try_lock_owned().map_err(|_| busy())?;
    let leases = c.leases.clone().try_write_owned().map_err(|_| busy())?;
    if c.paused() {
        return Err(busy());
    }
    let mut ticket = c.reset.lock().await;
    if !req.confirm
        || !ticket.as_ref().is_some_and(|t| {
            t.session == u.reset_scope() && t.nonce == req.id && t.expires > Instant::now()
        })
    {
        return Err(bad("确认已失效，请重新操作"));
    }
    *ticket = None;
    drop(ticket);
    c.maintenance.store(true, Ordering::SeqCst);
    // Finish an accepted reset even when the tab closes during cleanup.
    let runtime = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || {
        runtime.block_on(async move {
            let _locks = (operation, leases);
            let c = &app.backup;
            let _exclusive = c.access.write().await;
            let next = c.for_library(id());
            let ready = match stage(&app, &next, &u).await {
                Ok(ready) => ready,
                Err(e) => {
                    // Only unpause if we know the active pointer has not changed.
                    if sqlx::query_scalar::<_, String>(
                        "SELECT id FROM libraries WHERE state='active'",
                    )
                    .fetch_one(&c.db)
                    .await
                    .is_ok_and(|g| g == c.generation)
                    {
                        let _ = restore::recover(c).await;
                        c.maintenance.store(false, Ordering::SeqCst);
                    }
                    return Err(e);
                }
            };
            for (_, user) in app.sessions.write().await.drain() {
                user.cancel.cancel();
            }
            for (_, grant) in app.grants.write().await.drain() {
                grant.cancel.cancel();
            }
            c.live.lock().await.clear();
            app.db.close().await;
            if resume(&next).await.is_err() {
                c.reset_failed.store(true, Ordering::SeqCst);
                tracing::error!("清盘未完成，请检查存储权限后重启服务继续清理");
                return Err(conflict("清盘未完成，请检查存储权限后重启服务继续清理"));
            }
            install(ready);
            ok()
        })
    })
    .await?
}

async fn stage(app: &App, next: &Control, u: &User) -> Result<App> {
    let c = &app.backup;
    u.admin()?;
    sqlx::query("INSERT INTO libraries VALUES(?,'staging',?)")
        .bind(&next.generation)
        .bind(now())
        .execute(&c.db)
        .await?;
    crate::backup::layout::mark_new(next).await?;
    fs::create_dir(next.data()).await?;
    fs::create_dir(next.media()).await?;
    fs::File::create_new(next.data().join("library.sqlite"))
        .await?
        .sync_all()
        .await?;
    let ready = open_library(next.clone(), app.secure)
        .await
        .map_err(|_| bad("新库启动检查失败"))?;
    for dir in [next.data(), c.root.clone(), c.objects.clone()] {
        sync_dir(&dir).await?;
    }
    // Copied-in archives can appear in the restore picker without a task.
    // Record only recognized YCB1 packages present at confirmation time.
    let mut archives = Vec::new();
    let mut entries = fs::read_dir(&c.formal).await?;
    while let Some(entry) = entries.next_entry().await? {
        if entry.file_type().await?.is_file()
            && let Some(name) = entry
                .file_name()
                .to_str()
                .and_then(|n| n.strip_suffix(".ycb"))
            && uuid(name).is_ok()
            && is_archive(&entry.path()).await?
        {
            archives.push(name.to_owned());
        }
    }
    let mut tx = c.db.begin().await?;
    for archive in archives {
        sqlx::query(
            "INSERT INTO tasks(id,kind,phase,updated,source) VALUES(?,'copied','done',?,?)",
        )
        .bind(id())
        .bind(now())
        .bind(archive)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query("UPDATE libraries SET state='purging' WHERE state='active' AND id=? RETURNING id")
        .bind(&c.generation)
        .fetch_one(&mut *tx)
        .await?;
    sqlx::query("UPDATE libraries SET state='purging' WHERE state='old'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE libraries SET state='active' WHERE id=? AND state='staging' RETURNING id")
        .bind(&next.generation)
        .fetch_one(&mut *tx)
        .await?;
    u.admin()?;
    tx.commit().await?;
    Ok(ready)
}

// Keep the purge journal until the old files, archives and upload records are gone.
// Startup runs this before exposing setup, including after a power failure.
pub(super) async fn resume(c: &Control) -> Result<()> {
    let libraries =
        sqlx::query_scalar::<_, String>("SELECT id FROM libraries WHERE state='purging'")
            .fetch_all(&c.db)
            .await?;
    if libraries.is_empty() {
        return Ok(());
    }
    if c.generation == "base" || !c.data().join("library.sqlite").is_file() || !c.media().is_dir() {
        return Err(conflict("活动库目录缺失"));
    }
    for g in libraries {
        restore::erase_library(c, &g).await?;
    }
    for name in ["distribution.key", "distribution.sealed", "setup-token"] {
        unlink(c.root.join(name)).await?;
    }
    let tasks = sqlx::query_as::<_, (String, String)>(
        "SELECT CASE WHEN kind='copied' THEN source ELSE id END,kind FROM tasks",
    )
    .fetch_all(&c.db)
    .await?;
    for (task, kind) in tasks {
        uuid(&task)?;
        if kind == "copied" {
            let path = c.formal.join(format!("{task}.ycb"));
            if fs::try_exists(&path).await? && is_archive(&path).await? {
                unlink(path).await?;
            }
            continue;
        }
        unlink(c.file(&task)).await?;
        unlink(c.temp.join(format!("{task}.part"))).await?;
        if kind == "server" {
            unlink(c.formal.join(format!("{task}.ycb"))).await?;
            unlink(c.formal.join(format!("{task}.part"))).await?;
        }
    }
    for dir in [&c.root, &c.objects, &c.temp, &c.formal] {
        sync_dir(dir).await?;
    }
    let mut tx = c.db.begin().await?;
    sqlx::query("DELETE FROM tasks").execute(&mut *tx).await?;
    sqlx::query("DELETE FROM libraries WHERE state='purging'")
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

async fn is_archive(path: &std::path::Path) -> Result<bool> {
    let mut options = fs::File::options();
    options.read(true);
    #[cfg(unix)]
    options
        .custom_flags((rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK).bits() as i32);
    let mut file = options.open(path).await?;
    let mut magic = [0; 4];
    let metadata = file.metadata().await?;
    if !metadata.is_file() || metadata.len() < 37 {
        return Ok(false);
    }
    file.read_exact(&mut magic).await?;
    Ok(&magic == b"YCB1")
}

async fn unlink(path: std::path::PathBuf) -> Result<()> {
    if let Err(e) = fs::remove_file(path).await
        && e.kind() != std::io::ErrorKind::NotFound
    {
        return Err(e.into());
    }
    Ok(())
}
