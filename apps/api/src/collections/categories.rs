use crate::{
    auth::User,
    gallery::title,
    http::error::{Reply, Result, Success, bad, missing, ok},
    state::{App, id},
};
use axum::{
    Json,
    extract::{Path, State},
};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub(super) struct LibraryCategory {
    id: String,
    name: String,
    presentation: String,
}
#[derive(Deserialize, ToSchema)]
pub(super) struct CategoryInput {
    name: String,
    presentation: String,
}
fn preset(value: &str) -> bool {
    matches!(value, "photo" | "comic" | "book" | "periodical")
}

pub(crate) async fn validate(
    tx: &mut sqlx::SqliteConnection,
    owner: &str,
    category: Option<&str>,
) -> Result<()> {
    if let Some(value) = category
        && !value.is_empty()
        && !preset(value)
    {
        sqlx::query("SELECT 1 FROM library_categories WHERE owner=? AND id=?")
            .bind(owner)
            .bind(value)
            .fetch_one(&mut *tx)
            .await?;
    }
    Ok(())
}
#[utoipa::path(get,path="/categories",operation_id="listCategories",responses((status=200,body=Vec<LibraryCategory>)))]
pub(super) async fn list(State(app): State<App>, u: User) -> Reply<Vec<LibraryCategory>> {
    let items = sqlx::query_as(
        "SELECT id,name,presentation FROM library_categories WHERE owner=? ORDER BY name",
    )
    .bind(&u.id)
    .fetch_all(&app.db)
    .await?;
    u.check()?;
    Ok(Json(items))
}
#[utoipa::path(post,path="/categories",operation_id="createCategory",request_body=CategoryInput,responses((status=200,body=LibraryCategory)))]
pub(super) async fn create(
    State(app): State<App>,
    u: User,
    Json(input): Json<CategoryInput>,
) -> Reply<LibraryCategory> {
    let name = title(&input.name)?;
    if !preset(&input.presentation) || name.chars().count() > 48 {
        return Err(bad("名称无效"));
    }
    let mut tx = app.transaction().await?;
    let item=sqlx::query_as("INSERT INTO library_categories(id,owner,name,presentation) VALUES(?,?,?,?) RETURNING id,name,presentation").bind(id()).bind(&u.id).bind(name).bind(&input.presentation).fetch_one(&mut *tx).await?;
    u.check()?;
    tx.commit().await?;
    Ok(Json(item))
}
#[utoipa::path(put,path="/categories/{id}",operation_id="updateCategory",params(("id"=String,Path)),request_body=CategoryInput,responses((status=200,body=LibraryCategory)))]
pub(super) async fn update(
    State(app): State<App>,
    u: User,
    Path(cid): Path<String>,
    Json(input): Json<CategoryInput>,
) -> Reply<LibraryCategory> {
    let name = title(&input.name)?;
    if !preset(&input.presentation) || name.chars().count() > 48 {
        return Err(bad("名称无效"));
    }
    let mut tx = app.transaction().await?;
    let updated=sqlx::query_as("UPDATE library_categories SET name=?,presentation=? WHERE id=? AND owner=? RETURNING id,name,presentation")
 .bind(name).bind(input.presentation).bind(&cid).bind(&u.id).fetch_one(&mut *tx).await?;
    sqlx::query("UPDATE collections SET revision=revision+1 WHERE owner=? AND category=?")
        .bind(&u.id)
        .bind(&cid)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE collection_items SET series_position=(SELECT seq FROM publication_keys p WHERE p.collection=collection_items.collection AND p.asset=collection_items.asset)
 WHERE collection IN (SELECT id FROM collections WHERE owner=? AND category=?)")
 .bind(&u.id).bind(&cid).execute(&mut *tx).await?;
    u.check()?;
    tx.commit().await?;
    Ok(Json(updated))
}
#[utoipa::path(delete,path="/categories/{id}",operation_id="deleteCategory",params(("id"=String,Path)),responses((status=200,body=Success)))]
pub(super) async fn remove(State(app): State<App>, u: User, Path(cid): Path<String>) -> Reply {
    let mut tx = app.transaction().await?;
    if sqlx::query("DELETE FROM library_categories WHERE owner=? AND id=?")
        .bind(&u.id)
        .bind(&cid)
        .execute(&mut *tx)
        .await?
        .rows_affected()
        != 1
    {
        return Err(missing());
    }
    sqlx::query("UPDATE assets SET category=NULL WHERE owner=? AND category=?")
        .bind(&u.id)
        .bind(&cid)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "UPDATE assets SET pending_album_category=NULL WHERE owner=? AND pending_album_category=?",
    )
    .bind(&u.id)
    .bind(&cid)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE collections SET category=NULL,revision=revision+1 WHERE owner=? AND category=?",
    )
    .bind(&u.id)
    .bind(&cid)
    .execute(&mut *tx)
    .await?;
    u.check()?;
    tx.commit().await?;
    ok()
}
