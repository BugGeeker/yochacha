use super::credits::{self, CreditInput};
use super::{membership::queue_cover, tags::write_tags};
use crate::auth::User;
use crate::gallery::title;
use crate::http::error::{Reply, Result, Success, conflict, missing, ok};
use crate::state::{App, Tx, id, now};
use crate::studios;
use axum::Json;
use axum::extract::{Path, State};
use serde::Deserialize;

#[derive(utoipa::ToSchema, serde::Serialize)]
pub(super) struct Created {
    id: String,
}

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Edit {
    title: String,
    /// 省略保留封面，null 恢复自动选择。
    #[serde(default, deserialize_with = "nullable_string")]
    #[schema(value_type=Option<String>)]
    cover: Option<Option<String>>,
    revision: i64,
    #[serde(default, rename = "studioId", deserialize_with = "nullable_string")]
    #[schema(value_type=Option<String>)]
    studio_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "nullable_string")]
    #[schema(value_type=Option<String>)]
    studio: Option<Option<String>>,
    creator: Option<String>,
    creators: Option<Vec<CreditInput>>,
    issue: Option<u32>,
    category: Option<String>,
}

// 省略保留原值，显式 null 清空关联。
pub(super) fn nullable_string<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Create {
    #[serde(rename = "studioId")]
    studio_id: Option<String>,
    studio: Option<String>,
    title: String,
    creator: Option<String>,
    creators: Option<Vec<CreditInput>>,
    issue: Option<u32>,
    category: Option<String>,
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
    let studio =
        studios::resolve(&mut tx, &u.id, e.studio_id.as_deref(), e.studio.as_deref()).await?;
    let inputs = match (e.creator, e.creators) {
        (Some(_), Some(_)) => return Err(crate::http::error::bad("请求参数无效")),
        (_, Some(list)) => list,
        (name, None) => credits::names(name.as_deref().unwrap_or_default()),
    };
    let cid = new_collection(
        &mut tx,
        &u.id,
        &e.title,
        &inputs,
        e.issue.unwrap_or_default(),
        studio.as_deref(),
    )
    .await?;
    if let Some(value) = e.category {
        super::categories::validate(&mut tx, &u.id, Some(&value)).await?;
        sqlx::query("UPDATE collections SET category=NULLIF(?, '') WHERE id=?")
            .bind(value)
            .bind(&cid)
            .execute(&mut *tx)
            .await?;
    }
    if !e.tags.is_empty() {
        write_tags(&mut tx, &u.id, &cid, "collection", e.tags).await?;
    }
    u.check()?;
    tx.commit().await?;
    Ok(Json(Created { id: cid }))
}

pub async fn new_collection(
    tx: &mut Tx<'_>,
    owner: &str,
    name: &str,
    creators: &[CreditInput],
    issue: u32,
    studio: Option<&str>,
) -> Result<String> {
    let cid = id();
    sqlx::query("INSERT INTO collections(id,owner,title,created,issue,studio) VALUES(?,?,?,?,?,?)")
        .bind(&cid)
        .bind(owner)
        .bind(title(name)?)
        .bind(now())
        .bind(issue)
        .bind(studio)
        .execute(&mut **tx)
        .await?;
    credits::replace(tx, owner, &cid, creators).await?;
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
    if e.revision != revision {
        return Err(conflict("作品集已变更，请刷新后再保存"));
    }
    credits::edit(&mut tx, &u.id, &cid, e.creator, e.creators).await?;
    if e.studio_id.is_some() && e.studio.is_some() {
        return Err(crate::http::error::bad("请求参数无效"));
    }
    let change_studio = e.studio_id.is_some() || e.studio.is_some();
    let studio = studios::resolve(
        &mut tx,
        &u.id,
        e.studio_id.flatten().as_deref(),
        e.studio.flatten().as_deref(),
    )
    .await?;
    if let Some(value) = e.category {
        super::categories::validate(&mut tx, &u.id, Some(&value)).await?;
        sqlx::query("UPDATE collections SET category=NULLIF(?, '') WHERE id=?")
            .bind(value)
            .bind(&cid)
            .execute(&mut *tx)
            .await?;
    }
    let cover = e.cover.unwrap_or_else(|| old.clone());
    let n=sqlx::query("UPDATE collections SET title=?1,cover=?2,revision=revision+1,
        issue=coalesce(?5,issue),
        studio=CASE WHEN ?6 THEN ?7 ELSE studio END WHERE id=?3 AND owner=?4 AND (?2 IS NULL OR EXISTS(SELECT 1 FROM collection_items i JOIN assets a ON a.id=i.asset WHERE i.collection=?3 AND i.asset=?2 AND a.visible=1))").bind(title(&e.title)?).bind(&cover).bind(&cid).bind(&u.id).bind(e.issue).bind(change_studio).bind(studio).execute(&mut *tx).await?;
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

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct EditAsset {
    title: String,
    collection: Option<String>,
    audience: Option<String>,
    author: Option<String>,
    category: Option<String>,
    #[serde(rename = "publicationYear")]
    publication_year: Option<u16>,
    edition: Option<u32>,
}

#[utoipa::path(
    patch,
    path = "/assets/{id}",
    operation_id = "editAsset",
    params(("id" = String, Path)),
    request_body = EditAsset,
    responses((status = 200, body = Success))
)]
pub(super) async fn edit_asset(
    State(app): State<App>,
    u: User,
    Path(a): Path<String>,
    Json(e): Json<EditAsset>,
) -> Reply {
    let mut tx = app.transaction().await?;
    if e.publication_year.is_some_and(|v| v > 9999) {
        return Err(crate::http::error::bad("请求参数无效"));
    }
    super::categories::validate(&mut tx, &u.id, e.category.as_deref()).await?;
    let n =sqlx::query("UPDATE assets SET category=nullif(coalesce(?,category),''),publication_year=nullif(coalesce(?,publication_year),0),edition=nullif(coalesce(?,edition),0),title=?,author=? WHERE id=? AND owner=? AND visible=1")
 .bind(e.category).bind(e.publication_year).bind(e.edition)
        .bind(title(&e.title)?)
        .bind(e.author.unwrap_or_default().trim())
        .bind(&a)
        .bind(&u.id)
        .execute(&mut *tx)
        .await?;
    if n.rows_affected() == 0 {
        return Err(missing());
    }
    if let Some(cid) = e.collection {
        let member: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM collection_items WHERE collection=c.id AND asset=?)
             FROM collections c WHERE c.id=? AND c.owner=?",
        )
        .bind(&a)
        .bind(&cid)
        .bind(&u.id)
        .fetch_one(&mut *tx)
        .await?;
        if !member {
            super::check_audience(&mut tx, &cid, e.audience.as_deref().unwrap_or_default()).await?;
            let wrapped = sqlx::query_scalar("SELECT wrapped FROM assets WHERE id=? AND owner=?")
                .bind(&a)
                .bind(&u.id)
                .fetch_one(&mut *tx)
                .await?;
            let key = crate::objects::asset_key(&u, &a, wrapped)?;
            let pos = sqlx::query_scalar(
                "SELECT coalesce(max(position),-1)+1 FROM collection_items WHERE collection=?",
            )
            .bind(&cid)
            .fetch_one(&mut *tx)
            .await?;
            super::attach(&mut tx, &u.id, key.as_ref(), &cid, &a, pos, None).await?;
            sqlx::query("UPDATE collections SET revision=revision+1 WHERE id=?")
                .bind(cid)
                .execute(&mut *tx)
                .await?;
        }
    }
    u.check()?;
    tx.commit().await?;
    ok()
}

#[test]
fn distinguishes_cover_commands() {
    use serde_json::json;
    for (value, expected) in [
        (json!({"title":"a","revision":0}), None),
        (json!({"title":"a","revision":0,"cover":null}), Some(None)),
        (
            json!({"title":"a","revision":0,"cover":"b"}),
            Some(Some("b".to_owned())),
        ),
    ] {
        assert_eq!(
            serde_json::from_value::<Edit>(value).unwrap().cover,
            expected
        );
    }
}
