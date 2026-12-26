use super::*;

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct FavoriteChange {
    id: String,
    kind: String,
    grant: Option<String>,
    add: Vec<String>,
    remove: Vec<String>,
}

async fn owned(tx: &mut sqlx::SqliteConnection, owner: &str, folder: &str) -> Result<()> {
    sqlx::query("SELECT id FROM favorite_folders WHERE id=? AND owner=?")
        .bind(folder)
        .bind(owner)
        .fetch_one(&mut *tx)
        .await?;
    Ok(())
}

/// 给一项作品增删收藏夹关联。共享作品必须传入有效的 grant。重复添加或移除不会改变结果。
#[utoipa::path(post,path="/favorites/change",operation_id="changeFavorites",request_body=FavoriteChange,responses((status=200,body=Success)))]
pub(super) async fn change(
    State(app): State<App>,
    u: User,
    Json(q): Json<FavoriteChange>,
) -> Reply {
    if !(1..=500).contains(&(q.add.len() + q.remove.len()))
        || q.add.iter().any(|i| q.remove.contains(i))
    {
        return Err(bad("收藏选择无效"));
    }
    let mut tx = app.transaction().await?;
    let collection = q.kind == "collection";
    let allowed = if collection {
        "SELECT 1 FROM collections c WHERE c.id=?1 AND
 ((?2 IS NULL AND c.owner=?3) OR EXISTS(SELECT 1 FROM shares s WHERE s.id=?2 AND s.recipient=?3 AND s.collection=c.id))"
    } else if matches!(q.kind.as_str(), "image" | "video") {
        "SELECT 1 FROM assets a WHERE a.id=?1 AND a.visible=1 AND a.kind=?4 AND
 ((?2 IS NULL AND a.owner=?3) OR EXISTS(SELECT 1 FROM shares s JOIN collection_items i ON i.collection=s.collection
 WHERE s.id=?2 AND s.recipient=?3 AND i.asset=a.id))"
    } else {
        return Err(missing());
    };
    let mut check = sqlx::query(allowed).bind(&q.id).bind(&q.grant).bind(&u.id);
    if !collection {
        check = check.bind(&q.kind);
    }
    check.fetch_one(&mut *tx).await?;
    let asset = (!collection).then_some(&q.id);
    let album = collection.then_some(&q.id);
    for folder in &q.add {
        owned(&mut tx, &u.id, folder).await?;
        sqlx::query(
            "INSERT INTO favorites(folder,asset,collection,grant_id)
             VALUES(?,?,?,?) ON CONFLICT DO NOTHING",
        )
        .bind(folder)
        .bind(asset)
        .bind(album)
        .bind(&q.grant)
        .execute(&mut *tx)
        .await?;
    }
    for folder in &q.remove {
        owned(&mut tx, &u.id, folder).await?;
        sqlx::query("DELETE FROM favorites WHERE folder=? AND (asset=? OR collection=?)")
            .bind(folder)
            .bind(asset)
            .bind(album)
            .execute(&mut *tx)
            .await?;
    }
    commit(&app, &u, tx).await?;
    ok()
}

#[derive(Deserialize, ToSchema)]
pub(super) struct FavoriteMove {
    source: String,
    destination: String,
    ids: Vec<String>,
}

/// 在自己的两个自定义收藏夹间原子移动 1 至 1000 项，保留喜欢状态和其他夹的关联。
#[utoipa::path(post,path="/favorites/move",operation_id="moveFavorites",request_body=FavoriteMove,responses((status=200,body=Success)))]
pub(super) async fn move_items(
    State(app): State<App>,
    u: User,
    Json(q): Json<FavoriteMove>,
) -> Reply {
    if q.source == q.destination
        || q.source == u.id
        || q.destination == u.id
        || !(1..=1000).contains(&q.ids.len())
    {
        return Err(bad("收藏选择无效"));
    }
    let mut tx = app.transaction().await?;
    owned(&mut tx, &u.id, &q.source).await?;
    owned(&mut tx, &u.id, &q.destination).await?;
    let ids = serde_json::json!(q.ids).to_string();
    // Check the complete selection in the same write transaction. A revoked item aborts the move.
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM visible_favorites
         WHERE owner=? AND folder=? AND target IN (SELECT value FROM json_each(?))",
    )
    .bind(&u.id)
    .bind(&q.source)
    .bind(&ids)
    .fetch_one(&mut *tx)
    .await?;
    if count != q.ids.len() as i64 {
        return Err(missing());
    }
    sqlx::query(
        "INSERT INTO favorites(folder,asset,collection,grant_id)
         SELECT ?,asset,collection,grant_id FROM favorites
         WHERE folder=? AND coalesce(asset,collection) IN (SELECT value FROM json_each(?))
         ORDER BY seq ON CONFLICT DO NOTHING",
    )
    .bind(&q.destination)
    .bind(&q.source)
    .bind(&ids)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "DELETE FROM favorites
         WHERE folder=? AND coalesce(asset,collection) IN (SELECT value FROM json_each(?))",
    )
    .bind(&q.source)
    .bind(&ids)
    .execute(&mut *tx)
    .await?;
    commit(&app, &u, tx).await?;
    ok()
}
