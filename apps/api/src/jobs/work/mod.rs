use crate::http::error::{Error, Result};
use crate::jobs::source::Input;
use crate::jobs::{Grant, JobOutcome};
use crate::objects;
use crate::state::{App, now};
use axum::http::StatusCode;
use sqlx::Row;
use yo_media::{Failure, Info, cover};

impl From<Failure> for Error {
    fn from(e: Failure) -> Self {
        Self(
            StatusCode::UNPROCESSABLE_ENTITY,
            match e {
                Failure::Io(_) => "请检查 FFmpeg、FFprobe 和存储权限",
                Failure::Encode => "转码失败，请检查编码器",
                Failure::Probe => "无法探测媒体，请检查格式及 FFmpeg 版本",
                Failure::Image(_) => "图片无法解码",
                Failure::ImageTooLarge => "图片尺寸过大，超出处理上限",
                Failure::Storage(_) => "媒体写入失败",
                Failure::Verify => "输出验证失败",
            },
        )
    }
}

struct Object {
    v: String,
    wrapped: Option<Vec<u8>>,
    size: u64,
}

struct Task<'a> {
    app: &'a App,
    g: &'a Grant,
    a: &'a str,
    trace: Option<std::sync::Arc<crate::jobs::Trace>>,
    orig: Object,
}
impl Drop for Task<'_> {
    fn drop(&mut self) {
        if let Some(trace) = &self.trace {
            trace.detach();
        }
    }
}
impl Task<'_> {
    fn stage(&self, s: crate::jobs::JobStage) {
        if let Some(t) = &self.trace {
            t.set(s);
        }
    }
}
mod cleanup;
pub(crate) mod direct;
mod image;
mod pdf;
mod previews;
mod reading;
pub(crate) use reading::fill_reading;
mod publish;
pub(super) use previews::repair;
mod video;
struct Outcome {
    kind: JobOutcome,
    reading: Option<Vec<u8>>,
    candidate: Option<Object>,
    notice: Option<&'static str>,
}
impl JobOutcome {
    fn converted(same_format: bool, resized: bool) -> Self {
        if !same_format {
            Self::Transcoded
        } else if resized {
            Self::Resized
        } else {
            Self::Reencoded
        }
    }
}
impl Outcome {
    fn source(notice: Option<&'static str>) -> Self {
        Self {
            reading: None,
            kind: JobOutcome::Kept,
            candidate: None,
            notice,
        }
    }
    fn converted(candidate: Object, same_format: bool, resized: bool) -> Self {
        Self {
            reading: None,
            kind: JobOutcome::converted(same_format, resized),
            candidate: Some(candidate),
            notice: None,
        }
    }
}

pub async fn run(app: &App, a: &str, g: &Grant) -> Result<()> {
    let _measuring = app.resources.rates.started(&g.owner);
    let row=sqlx::query("SELECT v.id,v.size,v.wrapped,v.mime,i.processing FROM variants v JOIN assets a ON v.asset=a.id JOIN imports i ON a.batch=i.id WHERE v.asset=? AND v.purpose='source'").bind(a).fetch_one(&app.db).await?;
    let t = Task {
        trace: Some(crate::jobs::Trace::start(app, g, a)),
        app,
        g,
        a,
        orig: Object {
            v: row.get("id"),
            size: row.get::<i64, _>("size") as u64,
            wrapped: row.get("wrapped"),
        },
    };
    let settings = crate::imports::settings::Processing::decode(row.get("processing"))?;
    let mime: &str = row.get("mime");
    // Interrupted encodes never become a second published file.
    for purpose in ["candidate", "reader960"] {
        let Some(stale) = t.existing(purpose).await? else {
            continue;
        };
        let mut tx = app.transaction().await?;
        g.check()?;
        retire(&mut tx, a, &stale.v).await?;
        tx.commit().await?;
        objects::discard(app, &stale.v).await?;
    }
    // Check the immutable upload before decoding. A valid output digest cannot
    // establish that the encoder actually read the bytes accepted by PUT.
    let (source_digest, pixels) = cleanup::inspect(
        app,
        g,
        a,
        &t.orig,
        mime.starts_with("image/") && mime != "image/avif",
    )
    .await?;
    let mut outcome = if mime == "application/pdf" {
        if t.existing("thumb").await?.is_none() {
            let thumb = t.pdf_thumb().await?;
            t.save("thumb", "image/webp", &thumb, None).await?;
        }
        Outcome::source(None)
    } else if mime.starts_with("video/") {
        t.video(mime, settings.video.unwrap_or_default()).await?
    } else {
        t.image(mime, settings.image.unwrap_or_default(), pixels)
            .await?
    };
    t.stage(crate::jobs::JobStage::Verifying);
    let digest = match &outcome.candidate {
        Some(candidate) => match cleanup::verify(app, g, a, candidate).await {
            Ok(digest) => digest,
            Err(_) => {
                g.check()?;
                // Re-probe original dimensions and keep the source only if it also verifies.
                let source_digest = cleanup::verify(app, g, a, &t.orig).await?;
                if mime.starts_with("video/") {
                    t.video(mime, Default::default()).await?;
                } else {
                    t.image(mime, Default::default(), pixels).await?;
                }
                outcome = Outcome::source(Some("转换结果无法验证"));
                source_digest
            }
        },
        None => source_digest,
    };
    t.stage(crate::jobs::JobStage::Writing);
    // Only persist a preview for the outcome that passed final verification.
    // A failed candidate can still fall back to a different main file.
    if let Some(bytes) = outcome.reading.take() {
        let _ = t.save("reader960", "image/webp", &bytes, None).await;
        g.check()?;
    }
    let selected = outcome.candidate.as_ref().unwrap_or(&t.orig);
    let gate = app.gate.lock().await;
    g.check()?;
    let mut tx = app.transaction().await?;
    let obsolete = sqlx::query_scalar::<_, String>(
        "SELECT id FROM variants WHERE asset=? AND id!=? AND purpose NOT IN ('thumb','reader960')",
    )
    .bind(a)
    .bind(&selected.v)
    .fetch_all(&mut *tx)
    .await?;
    for id in &obsolete {
        retire(&mut tx, a, id).await?;
    }
    sqlx::query(
        "UPDATE variants SET purpose='main',verified=1 WHERE id=? AND asset=? RETURNING id",
    )
    .bind(&selected.v)
    .bind(a)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("INSERT OR IGNORE INTO integrity VALUES(?,?)")
        .bind(&selected.v)
        .bind(digest)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE assets SET visible=1 WHERE id=?")
        .bind(a)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE jobs SET progress=100,state='done',updated=?,notice=?,outcome=?,error=NULL WHERE asset=? AND state='running' RETURNING asset").bind(now()).bind(outcome.notice).bind(outcome.kind).bind(a).fetch_one(&mut *tx).await?;
    sqlx::query("UPDATE collections SET revision=revision+1 WHERE id IN (SELECT collection FROM collection_items WHERE asset=?)").bind(a).execute(&mut *tx).await?;
    let readers=sqlx::query_scalar::<_,String>("SELECT DISTINCT s.recipient FROM shares s JOIN collection_items i ON i.collection=s.collection WHERE i.asset=?").bind(a).fetch_all(&mut *tx).await?;
    sqlx::query("INSERT OR REPLACE INTO cover_queue(collection) SELECT i.collection FROM collection_items i JOIN collections c ON c.id=i.collection WHERE i.asset=? AND c.cover IS NULL").bind(a).execute(&mut *tx).await?;
    g.check()?;
    tx.commit().await?;
    drop(gate);
    app.resources
        .rates
        .published(&g.owner, 1, mime.split('/').next().unwrap_or_default());
    app.media_activity.record(1);
    // A short job can start and finish between consecutive SSE samples.
    {
        let mut events = app.cover_events.lock().unwrap();
        for uid in readers.iter().chain(std::iter::once(&g.owner)) {
            *events.entry(uid.clone()).or_default() += 1;
        }
    }
    for id in obsolete {
        if objects::discard(app, &id).await.is_err() {
            tracing::warn!("临时文件将在启动时清理")
        }
    }
    Ok(())
}
async fn retire(tx: &mut sqlx::SqliteConnection, asset: &str, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM variants WHERE id=? AND asset=? RETURNING id")
        .bind(id)
        .bind(asset)
        .fetch_one(&mut *tx)
        .await?;
    sqlx::query("INSERT OR IGNORE INTO staging VALUES(?)")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    Ok(())
}

pub(super) use cleanup::migrate_one;
/// 从主文件重新采样视频海报。
pub(super) async fn resample(
    app: &App,
    a: &str,
    g: &Grant,
    old: &str,
    quality: f32,
) -> Result<bool> {
    let rows = sqlx::query(
        "SELECT id,size,wrapped,mime FROM variants WHERE asset=? AND purpose='main' AND verified=1",
    )
    .bind(a)
    .fetch_all(&app.db)
    .await?;
    for row in rows {
        g.check()?;
        let t = Task {
            trace: None,
            app,
            g,
            a,
            orig: Object {
                v: row.get("id"),
                size: row.get::<i64, _>("size") as u64,
                wrapped: row.get("wrapped"),
            },
        };
        let format = if matches!(
            row.get::<&str, _>("mime"),
            "video/webm" | "video/x-matroska"
        ) {
            "matroska"
        } else {
            "mov"
        };
        let Ok(src) = t.input(&t.orig, format).await else {
            continue;
        };
        let Ok(Ok(info)) =
            tokio::time::timeout(std::time::Duration::from_secs(8), src.probe()).await
        else {
            continue;
        };
        let Ok((thumb, analysis)) = src.poster(info.duration).await else {
            continue;
        };
        if analysis.quality < quality + cover::IMPROVEMENT {
            g.check()?;
            let mut tx = app.transaction().await?;
            sqlx::query("UPDATE cover_analysis SET phase='ready' WHERE thumb=?")
                .bind(old)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            return Ok(false);
        }
        t.save("thumb", "image/webp", &thumb, Some(old)).await?;
        return Ok(true);
    }
    Err(Failure::Probe.into())
}
