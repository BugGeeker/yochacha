use super::{Card, item, title};
use crate::{
    auth::User,
    http::error::{Id, Reply, Result, Success, bad, missing, ok},
    state::{App, WriteTx, id},
};
use axum::{
    Json,
    extract::{Path, State},
};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};

mod read;
mod write;

pub(super) fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .routes(routes!(read::folders, create))
        .routes(routes!(rename, remove))
        .routes(routes!(read::search))
        .routes(routes!(read::status))
        .routes(routes!(write::change))
        .routes(routes!(write::move_items))
}

#[derive(Deserialize, ToSchema)]
struct FavoriteName {
    name: String,
}

async fn commit(app: &App, u: &User, mut tx: WriteTx) -> Result<()> {
    sqlx::query("UPDATE favorite_folders SET revision=revision+1 WHERE id=? AND owner=?")
        .bind(&u.id)
        .bind(&u.id)
        .execute(&mut *tx)
        .await?;
    u.check()?;
    tx.commit().await?;
    let _ = app.favorite_events.send(u.id.clone());
    Ok(())
}

#[utoipa::path(post,path="/favorites",operation_id="createFavoriteFolder",request_body=FavoriteName,responses((status=200,body=Id)))]
async fn create(State(app): State<App>, u: User, Json(input): Json<FavoriteName>) -> Reply<Id> {
    let id = id();
    let mut tx = app.transaction().await?;
    sqlx::query("INSERT INTO favorite_folders(id,owner,name) VALUES(?,?,?)")
        .bind(&id)
        .bind(&u.id)
        .bind(title(&input.name)?)
        .execute(&mut *tx)
        .await?;
    commit(&app, &u, tx).await?;
    Ok(Json(Id { id }))
}

#[utoipa::path(put,path="/favorites/{id}",operation_id="renameFavoriteFolder",params(("id"=String,Path)),request_body=FavoriteName,responses((status=200,body=Success)))]
async fn rename(
    State(app): State<App>,
    u: User,
    Path(folder): Path<String>,
    Json(input): Json<FavoriteName>,
) -> Reply {
    let mut tx = app.transaction().await?;
    sqlx::query("UPDATE favorite_folders SET name=? WHERE id=? AND owner=? AND name IS NOT NULL RETURNING id")
 .bind(title(&input.name)?).bind(folder).bind(&u.id).fetch_one(&mut *tx).await?;
    commit(&app, &u, tx).await?;
    ok()
}

#[utoipa::path(delete,path="/favorites/{id}",operation_id="deleteFavoriteFolder",params(("id"=String,Path)),responses((status=200,body=Success)))]
async fn remove(State(app): State<App>, u: User, Path(folder): Path<String>) -> Reply {
    let mut tx = app.transaction().await?;
    sqlx::query(
        "DELETE FROM favorite_folders WHERE id=? AND owner=? AND name IS NOT NULL RETURNING id",
    )
    .bind(folder)
    .bind(&u.id)
    .fetch_one(&mut *tx)
    .await?;
    commit(&app, &u, tx).await?;
    ok()
}
