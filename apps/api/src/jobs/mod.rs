use crate::state::App;
use utoipa_axum::{router::OpenApiRouter, routes};
mod authorization;
mod covers;
mod discard;
mod events;
pub(crate) use events::changed;
pub(crate) mod history;
mod metrics;
mod monitor;
mod resources;
mod routes;
mod scheduler;
mod stages;
pub(crate) use resources::{Performance, Reservation, Resources};
pub(crate) use stages::{JobStage, MemoryWait, Trace};
mod source;
mod work;
pub(crate) use authorization::{Grant, expire};
pub(crate) use scheduler::worker;
pub(crate) use work::{direct, fill_reading};

#[derive(serde::Serialize, utoipa::ToSchema, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "TEXT", rename_all = "lowercase")]
enum JobOutcome {
    Kept,
    Transcoded,
    Resized,
    Reencoded,
}

pub(crate) fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .routes(routes!(routes::list))
        .routes(routes!(monitor::resources))
        .routes(routes!(routes::discard))
        .routes(routes!(discard::legacy))
        .routes(routes!(discard::preview, discard::confirm))
        .routes(routes!(covers::retry))
        .routes(routes!(routes::pause))
        .routes(routes!(routes::retry))
        .routes(routes!(routes::retry_batch))
        .routes(routes!(routes::authorize))
        .routes(routes!(events::events))
}

// 小队列优先查待办，避免空闲时扫描账号下的所有作品。积压时允许 SQLite
// 改从账号索引查找，避免每轮遍历其他账号的大量任务。
fn queue_join(backlogged: bool) -> &'static str {
    if backlogged { "JOIN" } else { "CROSS JOIN" }
}
