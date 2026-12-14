use super::{membership::queue_cover, tags::write_tags};
use crate::auth::User;
use crate::creators;
use crate::gallery::title;
use crate::http::error::{Reply, Result, Success, conflict, missing, ok};
use crate::state::{App, Tx, id, now};
use axum::Json;
use axum::extract::{Path, State};
use serde::Deserialize;

#[derive(utoipa::ToSchema, serde::Serialize)]
pub(super) struct Created {
    id: String,
    #[serde(rename = "tagsSaved")]
    tags_saved: bool,
}

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Edit {
    title: String,
    /// 省略保留封面，null 恢复自动选择。提交此字段时必须带 revision。
    #[serde(default, deserialize_with = "cover_input")]
    #[schema(value_type=Option<String>)]
    cover: Option<Option<String>>,
    revision: Option<i64>,
    author: Option<String>,
    creator: Option<String>,
    issue: Option<u32>,
}

// 缺省保留原值，显式 null 才恢复自动选择。
fn cover_input<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Create {
    title: String,
    creator: Option<String>,
    issue: Option<u32>,
    #[serde(default)]
    tags: Vec<String>,
}

#[utoipa::path(
    post,
    path = "/collections",
    operation_id = "createCollection",
    request_body = Create,
    responses((status = 200, body = Created))
)]
pub(super) async fn create(
    State(app): State<App>,
    u: User,
    Json(e): Json<Create>,
) -> Reply<Created> {
    let mut tx = app.transaction().await?;
    let cid = new_collection(
        &mut tx,
        &u.id,
        &e.title,
        e.creator.as_deref().unwrap_or_default(),
        e.issue.unwrap_or_default(),
    )
    .await?;
    if !e.tags.is_empty() {
        write_tags(&mut tx, &u.id, &cid, "collection", e.tags).await?;
    }
    u.check()?;
    tx.commit().await?;
    Ok(Json(Created {
        id: cid,
        tags_saved: true,
    }))
}

pub async fn new_collection(
    tx: &mut Tx<'_>,
    owner: &str,
    name: &str,
    creator: &str,
    issue: u32,
) -> Result<String> {
    let cid = id();
    let pid = creators::resolve(tx, owner, creator).await?;
    sqlx::query(
        "INSERT INTO collections(id,owner,title,created,creator,issue) VALUES(?,?,?,?,?,?)",
    )
    .bind(&cid)
    .bind(owner)
    .bind(title(name)?)
    .bind(now())
    .bind(pid)
    .bind(issue)
    .execute(&mut **tx)
    .await?;
    Ok(cid)
}

#[utoipa::path(
    patch,
    path = "/collections/{id}",
    operation_id = "editCollection",
    params(("id" = String, Path)),
    request_body = Edit,
    responses((status = 200, body = Success))
)]
pub(super) async fn edit(
    State(app): State<App>,
    u: User,
    Path(cid): Path<String>,
    Json(e): Json<Edit>,
) -> Result<Json<Success>> {
    let mut tx = app.transaction().await?;
    let (revision, old): (i64, Option<String>) =
        sqlx::query_as("SELECT revision,cover FROM collections WHERE id=? AND owner=?")
            .bind(&cid)
            .bind(&u.id)
            .fetch_one(&mut *tx)
            .await?;
    if e.revision.is_some_and(|v| v != revision) || (e.cover.is_some() && e.revision.is_none()) {
        return Err(conflict("作品集已变更，请刷新后再保存"));
    }
    let pid = creators::resolve(&mut tx, &u.id, e.creator.as_deref().unwrap_or_default()).await?;
    let cover = e.cover.unwrap_or_else(|| old.clone());
    let n=sqlx::query("UPDATE collections SET title=?1,cover=?2,revision=revision+1,
        creator=CASE WHEN ?5 THEN ?6 ELSE creator END,issue=coalesce(?7,issue) WHERE id=?3 AND owner=?4 AND (?2 IS NULL OR EXISTS(SELECT 1 FROM collection_items WHERE collection=?3 AND asset=?2))").bind(title(&e.title)?).bind(&cover).bind(&cid).bind(&u.id).bind(e.creator.is_some()).bind(pid).bind(e.issue).execute(&mut *tx).await?;
    if n.rows_affected() == 0 {
        return Err(missing());
    }
    if old != cover {
        sqlx::query("DELETE FROM cover_choices WHERE collection=?")
            .bind(&cid)
            .execute(&mut *tx)
            .await?;
        queue_cover(&mut tx, &cid).await?;
    }
    u.check()?;
    tx.commit().await?;
    Ok(Json(Success { ok: true }))
}

#[utoipa::path(
    patch,
    path = "/assets/{id}",
    operation_id = "editAsset",
    params(("id" = String, Path)),
    request_body = Edit,
    responses((status = 200, body = Success))
)]
pub(super) async fn edit_asset(
    State(app): State<App>,
    u: User,
    Path(a): Path<String>,
    Json(e): Json<Edit>,
) -> Reply {
    let n = sqlx::query("UPDATE assets SET title=?,author=? WHERE id=? AND owner=? AND visible=1")
        .bind(title(&e.title)?)
        .bind(e.author.unwrap_or_default().trim())
        .bind(a)
        .bind(u.id)
        .execute(&app.db)
        .await?;
    if n.rows_affected() == 0 {
        return Err(missing());
    }
    ok()
}

#[utoipa::path(
    delete,
    path = "/collections/{id}",
    operation_id = "deleteCollection",
    params(("id" = String, Path)),
    responses((status = 200, body = Success))
)]
pub(super) async fn remove_collection(
    State(app): State<App>,
    u: User,
    Path(cid): Path<String>,
) -> Reply {
    let mut tx = app.transaction().await?;
    sqlx::query("DELETE FROM collections WHERE id=? AND owner=? RETURNING id")
        .bind(&cid)
        .bind(&u.id)
        .fetch_one(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM tags WHERE owner=? AND target=?")
        .bind(u.id)
        .bind(cid)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    ok()
}

#[test]
fn distinguishes_cover_commands() {
    use serde_json::json;
    for (value, expected) in [
        (json!({"title":"a"}), None),
        (json!({"title":"a","cover":null}), Some(None)),
        (json!({"title":"a","cover":"b"}), Some(Some("b".to_owned()))),
    ] {
        assert_eq!(
            serde_json::from_value::<Edit>(value).unwrap().cover,
            expected
        );
    }
}
