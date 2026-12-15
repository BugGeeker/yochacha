use super::*;
use crate::{http::error::missing, media::access::access, objects::file_key};
use axum::http::StatusCode;
use sqlx::Row;

#[derive(Deserialize, ToSchema)]
struct MediaRequest {
    asset: String,
    version: String,
    grant: Option<String>,
    start: u64,
}
#[derive(Deserialize, ToSchema)]
pub(super) struct TicketBatch {
    account: String,
    items: Vec<MediaRequest>,
}
#[derive(Serialize, ToSchema)]
struct MediaTicket {
    #[serde(skip)]
    primary: bool,
    version: String,
    mime: String,
    size: u64,
    blocks: u64,
    key: String,
    footer: Vec<u8>,
    urls: Vec<String>,
    start: u64,
    ttl: i64,
    fallback: bool,
    parallel: u8,
    prefetch: u8,
    timeout: u8,
}
#[derive(Serialize, ToSchema)]
struct TicketResult {
    direct: bool,
    ticket: Option<MediaTicket>,
}
#[derive(Serialize, ToSchema)]
pub(super) struct Tickets {
    items: Vec<TicketResult>,
}
impl Config {
    fn path(&self, v: &str, i: u64) -> String {
        format!(
            "/media/v1/{}/{}/{v}/{i}.bin",
            self.namespace, self.public.blocks
        )
    }
}
async fn one(app: &App, u: &User, c: &Config, r: &MediaRequest) -> Result<TicketResult> {
    let d = &c.public;
    let a = &r.asset;
    let v = &r.version;
    let gate = app.gate.lock().await;
    let k = access(app, u, a, r.grant.as_deref()).await?;
    let row = sqlx::query(
        "SELECT v.mime,v.purpose,v.size,v.wrapped FROM variants v JOIN assets a ON v.asset=a.id
         WHERE v.id=? AND v.asset=? AND a.visible=1 AND v.verified=1 AND v.purpose IN ('main','thumb')",
    )
    .bind(v)
    .bind(a)
    .fetch_one(&app.db)
    .await?;
    drop(gate);
    let mime: String = row.get("mime");
    if !d.enabled || !d.selected(row.get("purpose"), &mime) {
        return Ok(TicketResult {
            direct: true,
            ticket: None,
        });
    }
    let size = row.get::<i64, _>("size") as u64;
    let count = size.div_ceil(d.blocks * yo_storage::BLOCK as u64);
    if size > 64 << 30 || r.start >= count {
        return Err(missing());
    }
    let key = file_key(a, v, k.as_ref(), row.get("wrapped"))?.ok_or_else(denied)?;
    let footer = match app.store.encrypted_footer(v, &key, size).await {
        Ok(footer) => footer,
        Err(e) => {
            if row.get::<&str, _>("purpose") == "thumb" {
                crate::objects::queue_repair(app, v).await?;
            }
            return Err(e.into());
        }
    };
    let time = now();
    let paths = (r.start..count.min(r.start + 32))
        .map(|i| c.path(v, i))
        .collect();
    Ok(TicketResult {
        direct: false,
        ticket: Some(MediaTicket {
            primary: row.get::<&str, _>("purpose") == "main",
            version: r.version.clone(),
            mime,
            size,
            blocks: d.blocks,
            key: crypto::encode(&key),
            footer,
            urls: c.urls(paths, time)?,
            start: r.start,
            ttl: d.ttl,
            fallback: d.fallback,
            parallel: d.parallel,
            prefetch: d.prefetch,
            timeout: d.timeout,
        }),
    })
}
#[utoipa::path(post,path="/media/tickets",operation_id="mediaTickets",request_body=TicketBatch,responses((status=200,body=Tickets)))]
pub(super) async fn issue(
    State(app): State<App>,
    u: User,
    Json(batch): Json<TicketBatch>,
) -> Reply<Tickets> {
    if app.cdn.blocked() || !u.encrypted || batch.account != u.id {
        return Err(denied());
    }
    if !(1..=16).contains(&batch.items.len())
        || batch.items.iter().any(|i| {
            i.asset.len() != 36
                || i.version.len() != 36
                || i.grant.as_ref().is_some_and(|g| g.len() != 36)
        })
    {
        return Err(bad("每批限 1 至 16 个媒体版本"));
    }
    let _permit = app
        .cdn
        .limit
        .try_acquire()
        .map_err(|_| crate::http::error::Error(StatusCode::TOO_MANY_REQUESTS, "请求过多"))?;
    let c = app.cdn.current();
    let mut items = Vec::new();
    for r in &batch.items {
        items.push(one(&app, &u, &c, r).await.unwrap_or(TicketResult {
            direct: false,
            ticket: None,
        }));
    }
    // 文件校验期间可发生撤销、删除或替换。返回密钥之前在写锁下重新确认。
    let _gate = app.gate.lock().await;
    for (r, out) in batch.items.iter().zip(&mut items) {
        if out.ticket.is_none() {
            continue;
        }
        let valid: bool = sqlx::query_scalar(
            "SELECT EXISTS(
            SELECT 1 FROM variants v JOIN assets a ON a.id=v.asset
            WHERE v.id=? AND a.id=? AND a.visible=1 AND v.verified=1 AND v.purpose IN ('main','thumb')
            AND ((? IS NULL AND a.owner=?) OR EXISTS(
                SELECT 1 FROM shares s JOIN collection_items i ON i.collection=s.collection
                JOIN share_keys k ON k.grant_id=s.id AND k.asset=i.asset
                WHERE s.id=? AND s.recipient=? AND i.asset=a.id)))",
        )
        .bind(&r.version)
        .bind(&r.asset)
        .bind(&r.grant)
        .bind(&u.id)
        .bind(&r.grant)
        .bind(&u.id)
        .fetch_one(&app.db)
        .await?;
        if !valid
            || out.ticket.as_ref().is_some_and(|t| {
                t.primary
                    && t.size > t.blocks * yo_storage::BLOCK as u64
                    && !app.cdn.hold(&t.version)
            })
        {
            out.ticket = None
        }
    }
    u.check()?;
    if app.backup.paused() || !Arc::ptr_eq(&c, &app.cdn.current()) {
        return Err(conflict("CDN 设置已变更，请重试"));
    }
    Ok(Json(Tickets { items }))
}
#[derive(Serialize, ToSchema)]
pub(super) struct CdnProbe {
    origin: String,
    first: String,
    second: String,
    expired: String,
    key: String,
    version: String,
    digest: Vec<u8>,
    plain: Vec<u8>,
}
#[utoipa::path(post,path="/admin/cdn/probe",operation_id="probeCdn",responses((status=200,body=CdnProbe)))]
pub(super) async fn probe(State(app): State<App>, u: User) -> Reply<CdnProbe> {
    u.admin()?;
    let c = app.cdn.current();
    if !u.encrypted || !c.public.valid() || c.auth.is_empty() {
        return Err(denied());
    }
    let version = id();
    let path = c.path(&version, 0);
    let k = crypto::random();
    let plain = vec![
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 4,
        0, 0, 0, 181, 28, 12, 2, 0, 0, 0, 11, 73, 68, 65, 84, 120, 218, 99, 100, 248, 15, 0, 1, 5,
        1, 1, 39, 24, 227, 102, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    ];
    let cipher = crypto::seal(&k, &format!("v1/{version}/0"), &plain)?;
    let time = now();
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(&cipher).to_vec();
    let _gate = app.gate.lock().await;
    u.check()?;
    if !Arc::ptr_eq(&c, &app.cdn.current()) {
        return Err(conflict("设置已变更"));
    }
    *app.cdn.probe.write().unwrap() = Some(Probe {
        scope: u.probe_scope(),
        path: path.clone(),
        expires: time + 120,
        cipher,
    });
    Ok(Json(CdnProbe {
        origin: c.public.origin.clone(),
        first: c.sign(&path, time)?,
        second: c.sign(&path, time - 1)?,
        expired: c.sign(&path, time - 86400)?,
        key: crypto::encode(&k),
        version,
        digest,
        plain,
    }))
}
