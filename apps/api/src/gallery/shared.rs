use crate::auth::User;
use crate::gallery::{Page, item};
use crate::http::error::Result;
use crate::state::App;
use axum::Json;
use axum::extract::{Query, State};
use serde::Deserialize;
use sqlx::Row;

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct SharedQuery {
    summary: bool,
    collection_id: Option<String>,
}

#[utoipa::path(
    get,
    path = "/shared",
    operation_id = "getShared",
    params(("summary" = Option<bool>, Query), ("collectionId" = Option<String>, Query)),
    responses((status = 200, body = Shared))
)]
pub(super) async fn shared(
    State(app): State<App>,
    u: User,
    Query(q): Query<SharedQuery>,
) -> Result<Json<Shared>> {
    if q.summary {
        // 导航和单集阅读只需要共享状态及指定作品集的授权。
        let (has_shared, grant): (bool, Option<String>) = sqlx::query_as(
            "SELECT EXISTS(SELECT 1 FROM shares WHERE recipient=?1),
                    (SELECT id FROM shares WHERE recipient=?1 AND collection=?2)",
        )
        .bind(&u.id)
        .bind(q.collection_id)
        .fetch_one(&app.db)
        .await?;
        u.check()?;
        return Ok(Json(Shared::Summary(SharedSummary { has_shared, grant })));
    }
    let rows=sqlx::query("WITH cards AS (SELECT s.id grant_id,c.id,c.title,'collection' kind,NULL author,(SELECT count(*) FROM collection_items ci JOIN assets ready ON ready.id=ci.asset AND ready.visible=1 WHERE ci.collection=c.id)n,c.effective cover FROM collection_cards c JOIN shares s ON s.collection=c.id WHERE s.recipient=? ORDER BY c.created DESC) SELECT d.*,m.width,m.height,m.duration,'' tags,(SELECT id FROM variants WHERE asset=d.cover AND purpose='main' AND verified=1 AND mime LIKE 'image/%') main_image,v.id thumbnail,f.x fx,f.y fy FROM cards d LEFT JOIN assets m ON m.id=d.cover LEFT JOIN variants v ON v.asset=d.cover AND v.purpose='thumb' AND EXISTS(SELECT 1 FROM assets ready WHERE ready.id=v.asset AND ready.visible=1) LEFT JOIN cover_analysis f ON f.thumb=v.id").bind(&u.id).fetch_all(&app.db).await?;
    u.check()?;
    Ok(Json(Shared::Full(Page {
        scope_count: None,
        items: rows
            .iter()
            .map(|r| item(r, Some(r.get("grant_id"))))
            .collect(),
        next_cursor: None,
        tags: vec![],
    })))
}

#[derive(serde::Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct SharedSummary {
    has_shared: bool,
    #[schema(required)]
    grant: Option<String>,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
#[serde(untagged)]
pub(super) enum Shared {
    Full(Page),
    Summary(SharedSummary),
}
