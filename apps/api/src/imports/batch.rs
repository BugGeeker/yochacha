use super::settings::Processing;
use crate::auth::User;
use crate::gallery;
use crate::http::error::{Reply, Success, bad, ok};
use crate::objects::discard;
use crate::state::{App, id, now};
use axum::Json;
use axum::extract::{Path, Query, State};
use serde::Deserialize;
use sqlx::Row;
use yo_crypto as crypto;

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct Batch {
    id: String,
    items: Vec<String>,
    state: String,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct Incomplete {
    total: i64,
    items: Vec<PendingBatch>,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
struct PendingBatch {
    processing: Processing,
    id: String,
    count: i64,
    recipients: i64,
    remaining: i64,
    missing: Vec<MissingFile>,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
struct MissingFile {
    id: String,
    name: String,
}

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Item {
    name: String,
    kind: String,
    #[serde(default)]
    group: String,
    #[serde(default)]
    creator: String,
}

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Begin {
    processing: Option<Processing>,
    request: String,
    items: Vec<Item>,
}

#[utoipa::path(
    post,
    path = "/imports",
    operation_id = "beginImport",
    request_body = Begin,
    responses((status = 200, body = Batch))
)]
pub(super) async fn begin(State(app): State<App>, u: User, Json(req): Json<Begin>) -> Reply<Batch> {
    if req.request.is_empty()
        || req.request.len() > 100
        || req.items.is_empty()
        || req.items.len() > 5000
    {
        return Err(bad("批次需包含 1 到 5000 项"));
    }
    let mut settings = req.processing.unwrap_or_default();
    settings.validate()?;
    if !req.items.iter().any(|i| i.kind == "image") {
        settings.image = None;
    }
    if !req.items.iter().any(|i| i.kind == "video") {
        settings.video = None;
    }
    let mut tx = app.transaction().await?;
    u.check()?;
    let existing = sqlx::query("SELECT id,state FROM imports WHERE owner=? AND request=?")
        .bind(&u.id)
        .bind(&req.request)
        .fetch_optional(&mut *tx)
        .await?;
    if let Some(r) = existing {
        let batch: &str = r.get("id");
        let items = sqlx::query_scalar::<_, String>(
            "SELECT id FROM assets WHERE batch=? ORDER BY position",
        )
        .bind(batch)
        .fetch_all(&mut *tx)
        .await?;
        return Ok(Json(Batch {
            id: batch.to_owned(),
            items,
            state: r.get("state"),
        }));
    }
    let batch = id();
    sqlx::query("UPDATE import_clock SET revision=revision+1")
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO imports(id,owner,request,created,processing,revision) SELECT ?,?,?,?,?,revision FROM import_clock")
        .bind(&batch)
        .bind(&u.id)
        .bind(req.request)
        .bind(now())
        .bind(settings.encode()?)
        .execute(&mut *tx)
        .await?;
    let mut items = Vec::new();
    for (i, item) in req.items.into_iter().enumerate() {
        let a = id();
        let name = gallery::title(&item.name)?;
        if name.contains(['/', '\\']) || !matches!(item.kind.as_str(), "image" | "video") {
            return Err(bad("请上传图片或视频"));
        }
        if let Some(cid) = item.group.strip_prefix("existing:") {
            sqlx::query("SELECT id FROM collections WHERE owner=? AND id=?")
                .bind(&u.id)
                .bind(cid)
                .fetch_one(&mut *tx)
                .await?;
        } else if !item.group.is_empty() {
            gallery::title(item.group.trim_start_matches("new:"))?;
        }
        if !item.creator.trim().is_empty() {
            gallery::title(&item.creator)?;
            if !item.group.starts_with("new:") {
                return Err(bad("只有新建作品集能指定创作者"));
            }
        }
        let key = if u.encrypted {
            Some(crypto::seal(
                u.master()?,
                &format!("asset/{a}"),
                &*crypto::random(),
            )?)
        } else {
            None
        };
        sqlx::query("INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,wrapped,created,pending_creator) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(&a).bind(&u.id).bind(&batch).bind(name).bind(name).bind(item.kind).bind(item.group).bind(i as i64).bind(key).bind(now()).bind(item.creator.trim()).execute(&mut *tx).await?;
        items.push(a)
    }
    tx.commit().await?;
    Ok(Json(Batch {
        id: batch,
        items,
        state: "open".into(),
    }))
}

#[utoipa::path(
    delete,
    path = "/imports/{batch}",
    operation_id = "abortImport",
    params(("batch" = String, Path)),
    responses((status = 200, body = Success))
)]
pub(super) async fn abort(State(app): State<App>, u: User, Path(batch): Path<String>) -> Reply {
    let mut tx = app.transaction().await?;
    let objects=sqlx::query_scalar::<_,String>("SELECT v.id FROM variants v JOIN assets a ON v.asset=a.id WHERE a.batch=? AND a.owner=? AND a.visible=0").bind(&batch).bind(&u.id).fetch_all(&mut *tx).await?;
    for v in &objects {
        sqlx::query("INSERT INTO staging VALUES(?)")
            .bind(v)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("DELETE FROM assets WHERE batch=? AND owner=? AND visible=0")
        .bind(&batch)
        .bind(&u.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM imports WHERE owner=? AND state='open' AND id=? RETURNING id")
        .bind(&u.id)
        .bind(&batch)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    for v in objects {
        discard(&app, &v).await?
    }
    ok()
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct ImportPage {
    offset: Option<u32>,
    missing_offset: u32,
}

#[utoipa::path(
    get,
    path = "/imports",
    operation_id = "listImports",
    params(("offset" = Option<u32>, Query), ("missing_offset" = Option<u32>, Query)),
    responses((status = 200, body = Incomplete))
)]
pub(super) async fn incomplete(
    State(app): State<App>,
    u: User,
    Query(page): Query<ImportPage>,
) -> Reply<Incomplete> {
    let mut tx = app.db.begin().await?;
    let paged = page.offset.is_some();
    let total = sqlx::query_scalar("SELECT count(*) FROM imports WHERE owner=? AND state='open'")
        .bind(&u.id)
        .fetch_one(&mut *tx)
        .await?;
    let rows=sqlx::query("SELECT i.id,i.processing,count(a.id) n,sum(a.original_size IS NULL) remaining,
        (SELECT count(DISTINCT s.recipient) FROM assets t JOIN shares s ON s.collection=substr(t.grouping,10)
         JOIN collections c ON c.id=s.collection AND c.owner=i.owner
         WHERE t.batch=i.id AND t.grouping GLOB 'existing:*') recipients
        FROM (SELECT * FROM imports WHERE owner=? AND state='open' ORDER BY created DESC,id LIMIT ? OFFSET ?) i
        JOIN assets a ON a.batch=i.id GROUP BY i.id ORDER BY i.created DESC,i.id")
        .bind(&u.id).bind(if paged {1} else {-1}).bind(page.offset.unwrap_or(0)).fetch_all(&mut *tx).await?;
    let mut batches = Vec::new();
    for r in rows {
        let batch = r.get::<&str, _>("id");
        let missing=sqlx::query_as::<_,(String,String)>("SELECT id,name FROM assets WHERE batch=? AND owner=? AND original_size IS NULL ORDER BY position LIMIT ? OFFSET ?").bind(batch).bind(&u.id).bind(if paged {20} else {-1}).bind(page.missing_offset).fetch_all(&mut *tx).await?;
        batches.push(PendingBatch {
            id: batch.to_owned(),
            processing: Processing::decode(r.get("processing"))?,
            count: r.get("n"),
            recipients: r.get("recipients"),
            remaining: r.get("remaining"),
            missing: missing
                .into_iter()
                .map(|(id, name)| MissingFile { id, name })
                .collect(),
        });
    }
    tx.commit().await?;
    u.check()?;
    Ok(Json(Incomplete {
        total,
        items: batches,
    }))
}
