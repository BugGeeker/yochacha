use crate::auth::User;
use crate::http::error::{Id, Reply, Result, Success, bad, conflict, ok};
use crate::state::{App, id};
use axum::Json;
use axum::extract::{Path, State};
use serde::Deserialize;
use sqlx::Row;
use yo_crypto as crypto;

#[derive(utoipa::ToSchema, serde::Serialize)]
pub(super) struct Shares {
    items: Vec<Share>,
}

#[derive(utoipa::ToSchema, serde::Serialize)]
struct Share {
    id: String,
    username: String,
}

pub(crate) async fn check_audience(
    tx: &mut sqlx::SqliteConnection,
    cid: &str,
    seen: &str,
) -> Result<()> {
    let current: Option<String> = sqlx::query_scalar(
        "SELECT group_concat(id,',' ORDER BY id) FROM shares WHERE collection=?",
    )
    .bind(cid)
    .fetch_one(&mut *tx)
    .await?;
    if current
        .as_deref()
        .map(crate::gallery::audience_key)
        .unwrap_or_default()
        != seen
    {
        return Err(conflict("共享范围已变化，请重新确认"));
    }
    Ok(())
}

pub(super) async fn wrap(
    tx: &mut sqlx::SqliteConnection,
    u: &User,
    grant: &str,
    public: &[u8],
    a: &str,
    wrapped: &[u8],
) -> Result<()> {
    let k = crypto::unwrap_key(u.master()?, &format!("asset/{a}"), wrapped)?;
    wrap_key(tx, &k, grant, public, a).await
}
pub(super) async fn wrap_key(
    tx: &mut sqlx::SqliteConnection,
    k: &yo_crypto::Key,
    grant: &str,
    public: &[u8],
    a: &str,
) -> Result<()> {
    let claim = crypto::share(public, &format!("grant/{grant}/{a}"), k)?;
    sqlx::query("INSERT OR REPLACE INTO share_keys VALUES(?,?,?)")
        .bind(grant)
        .bind(a)
        .bind(claim)
        .execute(&mut *tx)
        .await?;
    Ok(())
}

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Recipient {
    username: String,
}

#[utoipa::path(
    post,
    path = "/collections/{id}/shares",
    operation_id = "shareCollection",
    params(("id" = String, Path)),
    request_body = Recipient,
    responses((status = 200, body = Id))
)]
pub(super) async fn share(
    State(app): State<App>,
    u: User,
    Path(cid): Path<String>,
    Json(r): Json<Recipient>,
) -> Reply<Id> {
    let mut tx = app.transaction().await?;
    sqlx::query("SELECT id FROM collections WHERE id=? AND owner=?")
        .bind(&cid)
        .bind(&u.id)
        .fetch_one(&mut *tx)
        .await?;
    let target = sqlx::query(
        "SELECT id,public_key,verified FROM users WHERE username=? AND id<>? AND first_login=0",
    )
    .bind(r.username.trim())
    .bind(&u.id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| bad("未找到已激活的其他用户"))?;
    if u.encrypted && !target.get::<bool, _>("verified") {
        return Err(conflict("对方尚未完成密钥初始化"));
    }
    let grant = id();
    sqlx::query("INSERT INTO shares VALUES(?,?,?)")
        .bind(&grant)
        .bind(&cid)
        .bind(target.get::<&str, _>("id"))
        .execute(&mut *tx)
        .await?;
    if u.encrypted {
        let assets=sqlx::query("SELECT a.id,a.wrapped FROM assets a JOIN collection_items i ON i.asset=a.id WHERE i.collection=? AND a.owner=?").bind(&cid).bind(&u.id).fetch_all(&mut *tx).await?;
        for a in assets {
            wrap(
                &mut tx,
                &u,
                &grant,
                target.get("public_key"),
                a.get("id"),
                a.get("wrapped"),
            )
            .await?
        }
    }
    u.check()?;
    tx.commit().await?;
    Ok(Json(Id { id: grant }))
}

#[utoipa::path(
    get,
    path = "/collections/{id}/shares",
    operation_id = "listShares",
    params(("id" = String, Path)),
    responses((status = 200, body = Shares))
)]
pub(super) async fn grants(
    State(app): State<App>,
    u: User,
    Path(cid): Path<String>,
) -> Reply<Shares> {
    let rows=sqlx::query("SELECT s.id,u.username FROM shares s JOIN collections c ON s.collection=c.id JOIN users u ON s.recipient=u.id WHERE c.id=? AND c.owner=?").bind(cid).bind(u.id).fetch_all(&app.db).await?;
    Ok(Json(Shares {
        items: rows
            .iter()
            .map(|r| Share {
                id: r.get("id"),
                username: r.get("username"),
            })
            .collect(),
    }))
}

#[utoipa::path(
    delete,
    path = "/collections/{id}/shares/{grant}",
    operation_id = "unshare",
    params(("id" = String, Path), ("grant" = String, Path)),
    responses((status = 200, body = Success))
)]
pub(super) async fn unshare(
    State(app): State<App>,
    u: User,
    Path((cid, g)): Path<(String, String)>,
) -> Reply {
    let _gate = app.gate.lock().await;
    let recipient = sqlx::query_scalar::<_, String>(
        "DELETE FROM shares WHERE id=? AND collection=?
         AND collection IN (SELECT id FROM collections WHERE owner=?) RETURNING recipient",
    )
    .bind(g)
    .bind(cid)
    .bind(u.id)
    .fetch_one(&app.db)
    .await?;
    let _ = app.favorite_events.send(recipient);
    ok()
}
