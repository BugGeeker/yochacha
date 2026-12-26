use super::{Failure, Grant, Object, Task, retire};
use crate::auth::User;
use crate::http::error::Result;
use crate::objects::{asset_key, file_key};
use crate::state::App;
use sha2::{Digest, Sha256};
use sqlx::Row;

pub(super) async fn verify(app: &App, g: &Grant, a: &str, obj: &Object) -> Result<Vec<u8>> {
    Ok(inspect(app, g, a, obj, false).await?.0)
}
pub(super) async fn inspect(
    app: &App,
    g: &Grant,
    a: &str,
    obj: &Object,
    dimensions: bool,
) -> Result<(Vec<u8>, yo_media::ImageHint)> {
    let mut pixels = yo_media::ImageHint::default();
    let expected = sqlx::query_scalar::<_, Vec<u8>>("SELECT digest FROM integrity WHERE id=?")
        .bind(&obj.v)
        .fetch_optional(&app.db)
        .await?;
    let key = file_key(a, &obj.v, g.key.as_ref(), obj.wrapped.clone())?;
    let mut file = app.store.read(&obj.v, key, obj.size).await?;
    let mut hash = Sha256::new();
    let mut crc = crc32fast::Hasher::new();
    let mut pos = 0;
    while pos < obj.size {
        g.check()?;
        let part = file.part(pos, obj.size - 1).await?;
        if part.is_empty() {
            return Err(Failure::Verify.into());
        }
        if dimensions && pos == 0 {
            pixels = yo_media::image_hint(&part[..part.len().min(65536)]);
        }
        pos += part.len() as u64;
        crc.update(&part);
        hash.update(part);
    }
    let digest = hash.finalize().to_vec();
    if expected.as_ref().is_some_and(|d| d != &digest) {
        return Err(yo_storage::Error::Invalid.into());
    }
    let crc = i64::from(crc.finalize());
    let mut tx = app.transaction().await?;
    sqlx::query("INSERT OR IGNORE INTO zip_crc(version,crc) VALUES (?,?)")
        .bind(&obj.v)
        .bind(crc)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok((digest, pixels))
}

struct Checked {
    digest: Vec<u8>,
    width: i64,
    height: i64,
    duration: f64,
}
impl Task<'_> {
    async fn check_legacy(&self, mime: &str) -> Result<Checked> {
        let digest = verify(self.app, self.g, self.a, &self.orig).await?;
        // Legacy originals have no stored digest. Require a successful decode
        // before removing any alternatives, and use the selected file's size.
        let (width, height, duration) = if mime.starts_with("video/") || mime == "image/avif" {
            let format = if matches!(mime, "video/webm" | "video/x-matroska") {
                "matroska"
            } else {
                "mov"
            };
            let f = self.input(&self.orig, format).await?;
            let info = f.probe().await?;
            f.validate().await?;
            (
                info.width,
                info.height,
                if mime == "image/avif" {
                    0.
                } else {
                    info.duration
                },
            )
        } else {
            let (w, h, _) = self.source_thumbnail().await?;
            (w, h, 0.)
        };
        Ok(Checked {
            digest,
            width,
            height,
            duration,
        })
    }
}

// selected is the preferred object id, previous is the legacy role of the
// current main. A fallback must remain reversible after a restart or retry.
pub(in crate::jobs) async fn migrate_one(
    app: &App,
    u: &User,
    retired: &mut Vec<String>,
    backlogged: bool,
) -> Result<bool> {
    let join = crate::jobs::queue_join(backlogged);
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT l.asset,l.selected,l.previous,a.wrapped FROM legacy_media l
        {join} assets a ON a.id=l.asset WHERE a.owner=? AND l.failed=0 LIMIT 1"
    )))
    .bind(&u.id)
    .fetch_optional(&app.db)
    .await?;
    let Some(row) = row else { return Ok(false) };
    let a: &str = row.get("asset");
    let preferred: &str = row.get("selected");
    let previous: &str = row.get("previous");
    let mut g = Grant::new(&u.id, u.deadline(), asset_key(u, a, row.get("wrapped"))?);
    g.cancel = u.cancel.child_token();
    let candidates=sqlx::query("SELECT id,size,mime,wrapped,CASE WHEN purpose='main' THEN ? ELSE purpose END role
        FROM variants WHERE asset=? AND (id=? OR purpose='main'
        OR (verified=1 AND purpose IN ('display','reading','h264','av1')))
        ORDER BY CASE role WHEN 'original' THEN 0 WHEN 'av1' THEN 2 WHEN 'reading' THEN 2 ELSE 1 END")
        .bind(previous).bind(a).bind(preferred).fetch_all(&app.db).await?;
    let mut chosen = None;
    for v in &candidates {
        g.check()?;
        let t = Task {
            trace: None,
            app,
            g: &g,
            a,
            orig: Object {
                v: v.get("id"),
                size: v.get::<i64, _>("size") as u64,
                wrapped: v.get("wrapped"),
            },
        };
        match t.check_legacy(v.get("mime")).await {
            Ok(check) => {
                chosen = Some((v, check));
                break;
            }
            // Memory pressure says nothing about the integrity of the preferred file.
            Err(e) if e == crate::jobs::resources::LOW_MEMORY => return Err(e),
            Err(_) => (),
        }
    }
    u.check()?;
    let _gate = app.gate.lock().await;
    let mut tx = app.transaction().await?;
    let mut others: Vec<String> = Vec::new();
    let mut notice = Some("主文件校验未通过，保留全部文件");
    if let Some((v, check)) = chosen {
        let id: &str = v.get("id");
        sqlx::query("UPDATE variants SET purpose=? WHERE asset=? AND purpose='main'")
            .bind(previous)
            .bind(a)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "UPDATE variants SET purpose='main',verified=1 WHERE id=? AND asset=? RETURNING id",
        )
        .bind(id)
        .bind(a)
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query("INSERT OR IGNORE INTO integrity VALUES(?,?)")
            .bind(id)
            .bind(check.digest)
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE assets SET width=?,height=?,duration=? WHERE id=?")
            .bind(check.width)
            .bind(check.height)
            .bind(check.duration)
            .bind(a)
            .execute(&mut *tx)
            .await?;
        if id == preferred {
            notice = None;
            others = sqlx::query_scalar(
                "SELECT id FROM variants WHERE asset=? AND purpose NOT IN ('main','thumb')",
            )
            .bind(a)
            .fetch_all(&mut *tx)
            .await?;
            for id in &others {
                retire(&mut tx, a, id).await?;
            }
            sqlx::query("DELETE FROM legacy_media WHERE asset=?")
                .bind(a)
                .execute(&mut *tx)
                .await?;
        } else {
            notice = Some("首选文件校验失败，已使用可用副本并保留全部文件");
            sqlx::query("UPDATE legacy_media SET previous=? WHERE asset=?")
                .bind(v.get::<&str, _>("role"))
                .bind(a)
                .execute(&mut *tx)
                .await?;
        }
    } else {
        sqlx::query("UPDATE variants SET verified=0 WHERE asset=? AND purpose='main'")
            .bind(a)
            .execute(&mut *tx)
            .await?;
    }
    if notice.is_some() {
        sqlx::query("UPDATE legacy_media SET failed=1 WHERE asset=?")
            .bind(a)
            .execute(&mut *tx)
            .await?;
        tracing::warn!(asset = a, "首选文件校验失败，保留全部文件");
    }
    sqlx::query("UPDATE jobs SET notice=? WHERE asset=?")
        .bind(notice)
        .bind(a)
        .execute(&mut *tx)
        .await?;
    u.check()?;
    tx.commit().await?;
    retired.extend(others);
    Ok(true)
}
