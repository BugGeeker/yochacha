use super::{Permit, input, paths::FnosRef};
use crate::{
    http::error::{Result, bad, expired},
    imports::{settings::ImageSettings, upload},
    jobs::{self, Grant},
    state::App,
};

pub(super) async fn process(
    app: &App,
    p: &Permit,
    a: &str,
    source: FnosRef,
    stamp: String,
    settings: ImageSettings,
    ready: bool,
) -> Result<()> {
    let _slot = tokio::select! {
        _=p.cancel.cancelled()=>return Err(expired()),
        s=app.resources.slot()=>s,
    };
    p.check()?;
    let mut g = Grant::new(&p.owner, p.end, p.keys.get(a).cloned().ok_or_else(expired)?);
    g.cancel = p.cancel.child_token();
    if ready {
        match jobs::direct::recheck(app, &g, a).await {
            Ok(()) => return p.check(),
            Err(e) if e.0 == axum::http::StatusCode::BAD_REQUEST => (),
            Err(e) => return Err(e),
        }
        p.check()?;
        // Discard only this still-unsubmitted bundle. Leave its identity
        // and original ordinal intact for an explicit retry.
        let gate = app.gate.lock().await;
        p.check()?;
        let mut tx = app.transaction().await?;
        // Record failure in the same transaction as retirement. A restart
        // must not silently read the NAS again before an explicit retry.
        sqlx::query("UPDATE fnos_items SET reason='输出验证失败' WHERE task=? AND asset=? AND submitted=0 RETURNING asset")
            .bind(&p.task)
            .bind(a)
            .fetch_one(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM fnos_ready WHERE asset=?")
            .bind(a)
            .execute(&mut *tx)
            .await?;
        let ids = sqlx::query_scalar::<_, String>(
            "INSERT INTO staging SELECT id FROM variants WHERE asset=? RETURNING id",
        )
        .bind(a)
        .fetch_all(&mut *tx)
        .await?;
        sqlx::query("DELETE FROM variants WHERE asset=?")
            .bind(a)
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE assets SET original_size=NULL WHERE id=? AND visible=0")
            .bind(a)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        drop(gate);
        crate::objects::discard_many(app, &ids).await;
        return Err(bad("输出验证失败"));
    }
    let _active = super::Active::new(app, a, &p.owner);
    let trace = jobs::Trace::start(app, &g, a);
    let (data, memory) = input::image(app, p, &source, &stamp, &settings, &trace).await?;
    let Some(("image", mime)) = upload::detect(&data[..data.len().min(4096)]) else {
        return Err(bad("暂不支持此文件格式"));
    };
    jobs::direct::prepare(app, &g, a, mime, (data, memory), settings, trace).await
}
