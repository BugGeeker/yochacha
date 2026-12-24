use crate::backup::{Control, actor, busy, uuid};
use crate::http::error::{Reply, Result, Success, denied, ok};
use crate::state::{App, now};
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use sqlx::Row;
use tokio::fs;

async fn erase(c: &Control, task: &str) -> Result<()> {
    uuid(task)?;
    for path in [
        c.file(task),
        c.formal.join(format!("{task}.part")),
        c.temp.join(format!("{task}.part")),
    ] {
        if let Err(e) = fs::remove_file(path).await
            && e.kind() != std::io::ErrorKind::NotFound
        {
            return Err(e.into());
        }
    }
    sqlx::query("DELETE FROM tasks WHERE id=?")
        .bind(task)
        .execute(&c.db)
        .await?;
    Ok(())
}

#[utoipa::path(
    delete,
    path = "/admin/backups/{id}",
    operation_id = "clearBackup",
    params(("id" = String, Path)),
    responses((status = 200, body = Success))
)]
pub(super) async fn clear(State(app): State<App>, h: HeaderMap, Path(task): Path<String>) -> Reply {
    let c = &app.backup;
    let owner = actor(&app, &h).await?;
    let _lease = c.leases.try_write().map_err(|_| busy())?;
    let row = c.task(&owner, &task).await?;
    if (row.get::<&str, _>("kind") == "server" && row.get::<&str, _>("phase") == "ready")
        || matches!(
            row.get::<&str, _>("phase"),
            "snapshot" | "packing" | "maintenance" | "checking" | "unpacking" | "switching"
        )
    {
        return Err(denied());
    }
    erase(c, &task).await?;
    ok()
}

pub async fn retention(app: App) {
    loop {
        if app.db.is_closed() {
            return;
        }
        // Startup snapshot cleanup holds a read lease. Retry a missed sweep
        // without queueing a writer in front of new backups.
        let blocked = !app.backup.paused() && sweep(&app).await == Err(busy());
        tokio::time::sleep(std::time::Duration::from_secs(if blocked {
            2
        } else {
            600
        }))
        .await;
    }
}

async fn sweep(app: &App) -> Result<()> {
    let c = &app.backup;
    let _lease = c.leases.try_write().map_err(|_| busy())?;
    // Failed unlinks must not leave plaintext partial exports until expiry.
    // The exclusive lease excludes both live writers and task removal.
    let partials=sqlx::query_as::<_,(String,String)>(
        "SELECT id,kind FROM tasks WHERE kind IN ('browser','server') AND phase IN ('cancelled','failed')"
    ).fetch_all(&c.db).await?;
    for (id, kind) in partials {
        uuid(&id)?;
        let dir = if kind == "browser" {
            &c.temp
        } else {
            &c.formal
        };
        if let Err(error) = fs::remove_file(dir.join(format!("{id}.part"))).await
            && error.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!(%id,?error,"备份临时文件清理失败，将重试");
        }
    }
    let days = sqlx::query_scalar::<_, i64>("SELECT backup_retention_days FROM settings")
        .fetch_optional(&app.db)
        .await?
        .unwrap_or(7);
    let tasks = sqlx::query_scalar::<_, String>(
        "SELECT id FROM tasks WHERE updated<=? AND (kind!='server' OR phase!='ready')",
    )
    .bind(now() - days * 86400)
    .fetch_all(&c.db)
    .await?;
    for t in tasks {
        erase(c, &t).await?;
    }
    if !c.paused()
        && let Err(e) = super::records::sweep(c, now()).await
    {
        tracing::warn!(error = e.1, "备份记录核验暂缓");
    }
    Ok(())
}
