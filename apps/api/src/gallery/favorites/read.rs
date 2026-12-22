use super::*;

#[derive(Serialize, ToSchema)]
pub(super) struct FavoriteFolder {
    id: String,
    #[schema(required)]
    name: Option<String>,
    count: i64,
    #[schema(required)]
    preview: Option<Card>,
}

// Only hydrate media for the final page or one representative per folder.
// Reuse the gallery's shared-card redaction and never persist cover bytes.
const CARDS: &str = "
 ,cards AS MATERIALIZED (
 SELECT p.*,CASE WHEN p.kind='collection' THEN
 (SELECT effective FROM collection_cards WHERE id=p.target) ELSE p.target END cover FROM picked p)
 SELECT d.*,d.target id,CASE WHEN d.kind!='collection' THEN m.name END filename,
 NULL author,'' tags,NULL creator,NULL studio,NULL studio_name,c.issue,
 CASE WHEN d.kind='collection' THEN c.category ELSE m.category END category,
 m.width,m.height,m.duration,v.id thumbnail,f.x fx,f.y fy,
 (SELECT id FROM variants WHERE asset=m.id AND purpose='main' AND verified=1 AND mime LIKE 'image/%') main_image,
 CASE WHEN d.kind='collection' THEN
 (SELECT count(*) FROM collection_items WHERE collection=d.target AND media_class>=0)
 ELSE 1 END n
 FROM cards d LEFT JOIN collections c ON d.kind='collection' AND d.target=c.id AND d.grant_id IS NULL
 LEFT JOIN assets m ON d.cover=m.id AND m.visible=1
 LEFT JOIN variants v ON v.asset=m.id AND v.purpose='thumb' AND v.verified=1
 LEFT JOIN cover_analysis f ON f.thumb=v.id ";

/// 仅返回本人的收藏夹。name 为 null 时表示不可删除、不可改名的「我喜欢的作品」。
#[utoipa::path(get,path="/favorites",operation_id="listFavoriteFolders",responses((status=200,body=Vec<FavoriteFolder>)))]
pub(super) async fn folders(State(app): State<App>, u: User) -> Reply<Vec<FavoriteFolder>> {
    // SQLite takes the ungrouped columns from the unique maximum seq row.
    let sql = format!(
        "WITH recent AS MATERIALIZED (
 SELECT folder,count(*) amount,max(seq) newest,target,kind,title,grant_id FROM visible_favorites WHERE owner=?1 GROUP BY folder),
 picked AS (SELECT d.id folder_id,d.name,r.* FROM favorite_folders d LEFT JOIN recent r ON r.folder=d.id WHERE d.owner=?1)
 {CARDS} ORDER BY d.name IS NOT NULL,d.newest DESC,d.name"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(&u.id)
        .fetch_all(&app.db)
        .await?;
    u.check()?;
    Ok(Json(
        rows.iter()
            .map(|r| {
                let count = r.get::<Option<i64>, _>("amount").unwrap_or_default();
                FavoriteFolder {
                    id: r.get("folder_id"),
                    name: r.get("name"),
                    count,
                    preview: (count > 0).then(|| item(r, r.get("grant_id"))),
                }
            })
            .collect(),
    ))
}

#[derive(Deserialize, ToSchema)]
pub(super) struct FavoriteQuery {
    folder: Option<String>,
    query: Option<String>,
    kind: Option<String>,
    source: Option<String>,
    order: Option<String>,
    offset: Option<u32>,
}
#[derive(Serialize, ToSchema)]
pub(super) struct FavoritePage {
    items: Vec<Card>,
    more: bool,
}

/// 按账号、收藏夹和当前可见范围查询。省略 folder 时跨夹去重，每页 48 项。
/// kind 支持 image、video、collection，source 支持 own 和 shared。
/// order 支持 recent、oldest、name、reverse，offset 从 0 开始。
#[utoipa::path(post,path="/favorites/search",operation_id="searchFavorites",request_body=FavoriteQuery,responses((status=200,body=FavoritePage)))]
pub(super) async fn search(
    State(app): State<App>,
    u: User,
    Json(q): Json<FavoriteQuery>,
) -> Reply<FavoritePage> {
    if !matches!(
        q.kind.as_deref(),
        None | Some("image" | "video" | "collection")
    ) || !matches!(q.source.as_deref(), None | Some("own" | "shared"))
    {
        return Err(bad("收藏选择无效"));
    }
    let order = match q.order.as_deref().unwrap_or("recent") {
        "recent" => "saved DESC",
        "oldest" => "saved",
        "name" => "title COLLATE NOCASE,saved DESC",
        "reverse" => "title COLLATE NOCASE DESC,saved DESC",
        _ => return Err(bad("收藏选择无效")),
    };
    if let Some(folder) = &q.folder {
        sqlx::query("SELECT 1 FROM favorite_folders WHERE owner=? AND id=?")
            .bind(&u.id)
            .bind(folder)
            .fetch_one(&app.db)
            .await?;
    }
    let query = q.query.unwrap_or_default();
    if query.len() > 1000 {
        return Err(bad("筛选条件过长"));
    }
    // One folder already enforces uniqueness. Seek its recent index directly.
    // Across folders, use the latest visible reference for each work.
    // The only interpolated fragments are constants, including the order allowlist above.
    let (saved, scope, group) = if q.folder.is_some() {
        ("seq", "folder=?2", "")
    } else {
        ("max(seq)", "?2 IS NULL", "GROUP BY kind,target")
    };
    let sql = format!(
        "WITH picked AS MATERIALIZED (
            SELECT target,kind,title,grant_id,{saved} saved FROM visible_favorites
            WHERE owner=?1 AND {scope} AND (?3 IS NULL OR kind=?3)
            AND (?4 IS NULL OR (?4='shared' AND grant_id IS NOT NULL) OR (?4='own' AND grant_id IS NULL))
            AND (?5='' OR instr(lower(title),lower(?5))>0)
            {group} ORDER BY {order} LIMIT 49 OFFSET ?6)
         {CARDS} ORDER BY d.{order}"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(&u.id)
        .bind(q.folder)
        .bind(q.kind)
        .bind(q.source)
        .bind(query.trim())
        .bind(q.offset.unwrap_or_default() as i64)
        .fetch_all(&app.db)
        .await?;
    u.check()?;
    Ok(Json(FavoritePage {
        items: rows
            .iter()
            .take(48)
            .map(|r| item(r, r.get("grant_id")))
            .collect(),
        more: rows.len() > 48,
    }))
}

#[derive(Deserialize, ToSchema)]
pub(super) struct FavoriteIds {
    ids: Vec<String>,
}
#[derive(Serialize, ToSchema)]
pub(super) struct FavoriteMembership {
    id: String,
    folder: String,
}

#[utoipa::path(post,path="/favorites/status",operation_id="favoriteStatus",request_body=FavoriteIds,responses((status=200,body=Vec<FavoriteMembership>)))]
pub(super) async fn status(
    State(app): State<App>,
    u: User,
    Json(q): Json<FavoriteIds>,
) -> Reply<Vec<FavoriteMembership>> {
    if q.ids.len() > 1000 {
        return Err(bad("收藏选择无效"));
    }
    let rows = sqlx::query(
        "WITH requested AS (SELECT value FROM json_each(?2))
         SELECT target,folder FROM visible_favorites WHERE owner=?1 AND asset IN requested
         UNION ALL
         SELECT target,folder FROM visible_favorites WHERE owner=?1 AND collection IN requested",
    )
    .bind(&u.id)
    .bind(serde_json::json!(q.ids).to_string())
    .fetch_all(&app.db)
    .await?;
    u.check()?;
    Ok(Json(
        rows.iter()
            .map(|r| FavoriteMembership {
                id: r.get("target"),
                folder: r.get("folder"),
            })
            .collect(),
    ))
}
