use crate::{
    auth::User,
    gallery::Scope,
    http::error::{Reply, bad, conflict},
    state::App,
};
use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
#[derive(Serialize, Deserialize, ToSchema, sqlx::FromRow)]
pub(super) struct PdfPosition {
    version: String,
    page: i64,
    fraction: f64,
    rtl: bool,
    revision: i64,
}

#[utoipa::path(get,path="/assets/{id}/reading-position",operation_id="readPdfPosition",params(("id"=String,Path),("grant"=Option<String>,Query)),responses((status=200,body=PdfPosition)))]
pub(super) async fn read(
    State(app): State<App>,
    u: User,
    Path(id): Path<String>,
    Query(q): Query<Scope>,
) -> Reply<PdfPosition> {
    let _gate = app.gate.lock().await;
    super::access::access(&app, &u, &id, q.grant.as_deref()).await?;
    let p=sqlx::query_as("SELECT v.id version,coalesce(p.page,1) page,coalesce(p.fraction,0.0) fraction,coalesce(p.rtl,0) rtl,coalesce(p.revision,0) revision FROM variants v LEFT JOIN pdf_positions p ON p.asset=v.asset AND p.version=v.id AND p.reader=? WHERE v.asset=? AND v.purpose='main' AND v.mime='application/pdf' AND v.verified=1").bind(&u.id).bind(&id).fetch_one(&app.db).await?;
    u.check()?;
    Ok(Json(p))
}

#[utoipa::path(put,path="/assets/{id}/reading-position",operation_id="savePdfPosition",params(("id"=String,Path),("grant"=Option<String>,Query)),request_body=PdfPosition,responses((status=200,body=PdfPosition)))]
pub(super) async fn save(
    State(app): State<App>,
    u: User,
    Path(id): Path<String>,
    Query(q): Query<Scope>,
    Json(mut p): Json<PdfPosition>,
) -> Reply<PdfPosition> {
    let _gate = app.gate.lock().await;
    super::access::access(&app, &u, &id, q.grant.as_deref()).await?;
    let mut tx = app.transaction().await?;
    let (pages,rev):(i64,i64)=sqlx::query_as("SELECT a.pdf_pages,coalesce(p.revision,0) FROM assets a JOIN variants v ON v.asset=a.id AND v.id=? AND v.purpose='main' AND v.verified=1 LEFT JOIN pdf_positions p ON p.reader=? AND p.asset=a.id AND p.version=v.id WHERE a.id=? AND a.kind='pdf'").bind(&p.version).bind(&u.id).bind(&id).fetch_one(&mut *tx).await?;
    if !(1..=pages).contains(&p.page) || !(0.0..=1.0).contains(&p.fraction) {
        return Err(bad("请求参数无效"));
    }
    if rev != p.revision {
        return Err(conflict("阅读进度已在其他设备更新"));
    }
    p.revision += 1;
    sqlx::query("INSERT OR REPLACE INTO pdf_positions(reader,asset,version,page,fraction,rtl,revision) VALUES(?,?,?,?,?,?,?)").bind(&u.id).bind(&id).bind(&p.version).bind(p.page).bind(p.fraction).bind(p.rtl).bind(p.revision).execute(&mut *tx).await?;
    u.check()?;
    tx.commit().await?;
    Ok(Json(p))
}
