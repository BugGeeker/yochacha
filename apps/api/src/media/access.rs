use crate::auth::User;
use crate::http::error::{Result, denied, missing};
use crate::objects::asset_key;
use crate::state::App;
use sqlx::Row;
use yo_crypto as crypto;
use yo_crypto::Key;

pub async fn allowed(app: &App, u: &User, a: &str, g: Option<&str>) -> Result<()> {
    u.check()?;
    if let Some(grant) = g {
        let ok:i64=sqlx::query_scalar("SELECT count(*) FROM shares s JOIN collection_items i ON i.collection=s.collection JOIN assets a ON a.id=i.asset AND a.visible=1 WHERE s.id=? AND s.recipient=? AND i.asset=?").bind(grant).bind(&u.id).bind(a).fetch_one(&app.db).await?;
        if ok == 0 {
            return Err(missing());
        }
    }
    Ok(())
}

pub(super) async fn access(app: &App, u: &User, a: &str, g: Option<&str>) -> Result<Option<Key>> {
    allowed(app, u, a, g).await?;
    if let Some(grant) = g {
        if !u.encrypted {
            return Ok(None);
        }
        let w: Vec<u8> =
            sqlx::query_scalar("SELECT wrapped FROM share_keys WHERE grant_id=? AND asset=?")
                .bind(grant)
                .bind(a)
                .fetch_one(&app.db)
                .await?;
        return Ok(Some(crypto::receive(
            u.secret.as_ref().ok_or_else(denied)?,
            &format!("grant/{grant}/{a}"),
            &w,
        )?));
    }
    let r = sqlx::query("SELECT wrapped FROM assets WHERE id=? AND owner=? AND visible=1")
        .bind(a)
        .bind(&u.id)
        .fetch_one(&app.db)
        .await?;
    asset_key(u, a, r.get("wrapped"))
}
