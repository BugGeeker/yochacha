use crate::auth::User;
use crate::http::error::{Reply, Result, bad};
use crate::state::id;
use axum::Json;
use axum::extract::Path;
use serde::Deserialize;
use tokio::sync::Mutex;

// 只把随机索引交给浏览器历史，搜索文本随登录会话释放。
pub type SavedFilters = Mutex<std::collections::VecDeque<(String, Search)>>;
#[derive(Deserialize, serde::Serialize, Clone, utoipa::ToSchema)]
pub(crate) struct Search {
    query: String,
    selected: Vec<String>,
    include: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    issue: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    format: Option<String>,
}

#[utoipa::path(
    post,
    path = "/filters",
    operation_id = "saveFilter",
    request_body = Search,
    responses((status = 200, body = crate::http::error::Id))
)]
pub(super) async fn save_filter(
    u: User,
    Json(search): Json<Search>,
) -> Reply<crate::http::error::Id> {
    if search.query.len() > 1000
        || search.selected.len() > 100
        || search.selected.iter().any(|s| s.len() > 128)
    {
        return Err(bad("筛选条件过长"));
    }
    let key = id();
    let mut saved = u.filters.lock().await;
    saved.push_front((key.clone(), search));
    saved.truncate(64);
    Ok(Json(crate::http::error::Id { id: key }))
}

#[utoipa::path(
    get,
    path = "/filters/{key}",
    operation_id = "getFilter",
    params(("key" = String, Path)),
    responses((status = 200, body = Option<Search>))
)]
pub(super) async fn read_filter(u: User, Path(key): Path<String>) -> Result<Json<Option<Search>>> {
    let saved = u.filters.lock().await;
    Ok(Json(
        saved
            .iter()
            .find(|(k, _)| k == &key)
            .map(|(_, v)| v.clone()),
    ))
}
