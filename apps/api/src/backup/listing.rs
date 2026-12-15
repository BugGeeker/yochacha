use crate::backup::{actor, uuid};
use crate::http::error::{Reply, Result};
use crate::state::App;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use sqlx::Row;
use tokio::fs;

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
    path = "/admin/backups/{id}",
    operation_id = "backupStatus",
    params(("id" = String, Path)),
    responses((status = 200, body = Task))
)]
pub(super) async fn status(
    State(app): State<App>,
    h: HeaderMap,
    Path(task): Path<String>,
) -> Reply<Task> {
    let owner = actor(&app, &h).await?;
    Ok(Json(summary(&app.backup.task(&owner, &task).await?)))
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
        "SELECT * FROM tasks WHERE library=? AND owner=? ORDER BY updated DESC,rowid DESC",
    )
    .bind(&c.generation)
    .bind(&owner)
    .fetch_all(&c.db)
    .await?;
    let old = sqlx::query("SELECT id,created FROM libraries WHERE state='old'")
        .fetch_all(&c.db)
        .await?;
    let mut archives = Vec::new();
    let mut files = fs::read_dir(&c.formal).await?;
    while let Some(f) = files.next_entry().await? {
        if f.file_type().await?.is_file()
            && let Some(n) = f.file_name().to_str().and_then(|s| s.strip_suffix(".ycb"))
            && uuid(n).is_ok()
        {
            archives.push(ArchiveFile {
                id: n.to_owned(),
                size: f.metadata().await?.len(),
            })
        }
    }

    Ok(Json(Backups {
        items: rows.iter().map(summary).collect(),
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
    app: State<App>,
    headers: HeaderMap,
    task: Path<String>,
) -> Reply<Task> {
    status(app, headers, task).await
}
