use crate::backup::{actor, records};
use crate::http::error::{Reply, Result};
use crate::state::App;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use sqlx::Row;

#[derive(serde::Serialize, utoipa::ToSchema, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "TEXT", rename_all = "lowercase")]
enum TaskKind {
    Browser,
    Server,
    Stream,
    Upload,
    Restore,
}

#[derive(serde::Serialize, utoipa::ToSchema, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "TEXT", rename_all = "lowercase")]
enum TaskPhase {
    Snapshot,
    Packing,
    Ready,
    Upload,
    Preview,
    Maintenance,
    Unpacking,
    Checking,
    Switching,
    Done,
    Failed,
    Cancelled,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(crate) struct Task {
    id: String,
    kind: TaskKind,
    phase: TaskPhase,
    done: i64,
    total: i64,
    updated: i64,
    #[schema(required)]
    error: Option<String>,
}

pub(super) fn summary(r: &sqlx::sqlite::SqliteRow) -> Task {
    Task {
        id: r.get("id"),
        kind: r.get("kind"),
        phase: r.get("phase"),
        done: r.get("done"),
        total: r.get("total"),
        updated: r.get("updated"),
        error: r
            .get::<Option<&str>, _>("error")
            .map(|key| crate::http::language::message(key).to_owned()),
    }
}

#[utoipa::path(
    get,
    path = "/admin/backups",
    operation_id = "listBackups",
    responses((status = 200, body = Backups))
)]
pub(super) async fn list(State(app): State<App>, h: HeaderMap) -> Result<Json<Backups>> {
    let owner = actor(&app, &h).await?;
    let c = &app.backup;
    let rows = sqlx::query(
        "SELECT t.*,r.directory FROM tasks t LEFT JOIN server_records r ON t.id=r.task WHERE t.library=? AND t.owner=? ORDER BY t.updated DESC,t.rowid DESC",
    )
    .bind(&c.generation)
    .bind(&owner)
    .fetch_all(&c.db)
    .await?;
    let old = sqlx::query("SELECT id,created FROM libraries WHERE state='old'")
        .fetch_all(&c.db)
        .await?;
    // If there is no server task on which to display a warning (e.g. an
    // initial restore), a failed directory scan must not look like an empty list.
    let files = match records::inventory(c).await {
        Ok(files) => Some(files),
        Err(_)
            if rows.iter().any(|r| {
                r.get::<&str, _>("kind") == "server" && r.get::<&str, _>("phase") == "ready"
            }) =>
        {
            None
        }
        Err(_) => {
            return Err(crate::http::error::Error(
                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                "无法核实备份文件",
            ));
        }
    };
    let marker = records::marker(c).await;
    let mut items = Vec::new();
    for row in &rows {
        let mut task = summary(row);
        if matches!(
            (&task.kind, &task.phase),
            (TaskKind::Server, TaskPhase::Ready)
        ) {
            let expected = row.get::<Option<&str>, _>("directory");
            let present = files.as_ref().and_then(|f| f.get(&task.id));
            if present != Some(&(task.total as u64)) {
                let missing = files.is_some()
                    && present.is_none()
                    && expected.is_some()
                    && expected == marker.as_deref()
                    && records::absent(&c.formal.join(format!("{}.ycb", task.id))).await;
                task.error = Some(
                    crate::http::language::message(if missing {
                        "未找到备份文件，正在复核"
                    } else {
                        "无法核实备份文件"
                    })
                    .to_owned(),
                );
            }
        }
        items.push(task);
    }
    let mut archives: Vec<_> = files
        .unwrap_or_default()
        .into_iter()
        .map(|(id, size)| ArchiveFile { id, size })
        .collect();
    archives.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(Json(Backups {
        items,
        archives,
        libraries: old
            .iter()
            .map(|r| OldLibrary {
                id: r.get("id"),
                created: r.get("created"),
            })
            .collect(),
    }))
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct Backups {
    items: Vec<Task>,
    archives: Vec<ArchiveFile>,
    libraries: Vec<OldLibrary>,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
struct ArchiveFile {
    id: String,
    size: u64,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
struct OldLibrary {
    id: String,
    created: i64,
}

#[utoipa::path(
    get,
    path = "/admin/restores/{id}",
    operation_id = "restoreStatus",
    params(("id" = String, Path)),
    responses((status = 200, body = Task))
)]
pub(super) async fn restore_status(
    State(app): State<App>,
    headers: HeaderMap,
    Path(task): Path<String>,
) -> Reply<Task> {
    let owner = actor(&app, &headers).await?;
    let row = app.backup.task(&owner, &task).await?;
    if row.get::<&str, _>("kind") != "restore" {
        return Err(crate::http::error::missing());
    }
    Ok(Json(summary(&row)))
}
