use crate::auth::User;
use crate::http::error::{Error, Result};
use crate::jobs::Grant;
use crate::jobs::source::Input;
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
                Failure::Storage(_) => "媒体写入失败",
                Failure::Verify => "输出验证失败，已保留原件",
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
    orig: Object,
}
mod cleanup;
mod image;
mod publish;
mod video;
pub(in crate::jobs) use cleanup::cleanup;
pub async fn run(app: &App, a: &str, g: &Grant, previews: bool) -> Result<()> {
    let row = sqlx::query(
        "SELECT id,size,wrapped,mime FROM variants WHERE asset=? AND purpose='original'",
    )
    .bind(a)
    .fetch_one(&app.db)
    .await?;
    let t = Task {
        app,
        g,
        a,
        orig: Object {
            v: row.get("id"),
            size: row.get::<i64, _>("size") as u64,
            wrapped: row.get("wrapped"),
        },
    };
    let mime: &str = row.get("mime");
    let video = mime.starts_with("video");
    if previews
        && matches!(mime, "image/png" | "image/jpeg" | "image/webp")
        && t.existing("thumb").await?.is_none()
    {
        let data = t.image_bytes().await?;
        let (width, height, thumb) =
            tokio::task::spawn_blocking(move || yo_media::thumbnail(&data)).await??;
        t.meta(width, height, 0.).await?;
        t.save("thumb", "image/webp", &thumb, None).await?;
        let _gate = app.gate.lock().await;
        g.check()?;
        sqlx::query("UPDATE jobs SET state='pending',progress=5,attempt=attempt-1,updated=? WHERE asset=? AND state='running'")
            .bind(now()).bind(a).execute(&app.db).await?;
        return Ok(());
    }
    let primary = if video {
        t.video(mime).await?
    } else {
        t.image(mime).await?
    };
    let compatible = t.existing("h264").await?.is_some();
    let _gate = app.gate.lock().await;
    g.check()?;
    let mut tx = app.transaction().await?;
    let mut state = "done";
    if let Some(obj) = primary
        && yo_domain::recyclable(t.orig.size, Some(obj.size), video, compatible)
    {
        sqlx::query("INSERT OR REPLACE INTO cleanup_tasks VALUES(?,?,?,?)")
            .bind(&t.orig.v)
            .bind(a)
            .bind(obj.v)
            .bind(now())
            .execute(&mut *tx)
            .await?;
        state = "cleanup";
    }
    sqlx::query("UPDATE jobs SET progress=100,state=?,updated=? WHERE asset=? AND state='running' RETURNING asset").bind(state).bind(now()).bind(a).fetch_one(&mut *tx).await?;
    g.check()?;
    tx.commit().await?;
    Ok(())
}

/// 只读取现存版本，不重跑视频编码，也不改变原件清理策略。
pub(super) async fn resample(
    app: &App,
    a: &str,
    g: &Grant,
    old: &str,
    quality: f32,
) -> Result<bool> {
    let rows=sqlx::query("SELECT id,size,wrapped,mime FROM variants WHERE asset=? AND ((purpose IN ('h264','av1') AND verified=1) OR purpose='original') ORDER BY CASE purpose WHEN 'h264' THEN 0 WHEN 'av1' THEN 1 ELSE 2 END").bind(a).fetch_all(&app.db).await?;
    for row in rows {
        g.check()?;
        let t = Task {
            app,
            g,
            a,
            orig: Object {
                v: row.get("id"),
                size: row.get::<i64, _>("size") as u64,
                wrapped: row.get("wrapped"),
            },
        };
        let format = if row.get::<&str, _>("mime") == "video/webm" {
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
            sqlx::query("UPDATE cover_analysis SET phase='ready' WHERE thumb=?")
                .bind(old)
                .execute(&app.db)
                .await?;
            return Ok(false);
        }
        t.save("thumb", "image/webp", &thumb, Some(old)).await?;
        return Ok(true);
    }
    Err(Failure::Probe.into())
}

// 旧 JPEG 只补阅读副本和缩略图，不进入原件清理流程。
pub(super) async fn backfill_jpeg(
    app: &App,
    u: &User,
    row: &sqlx::sqlite::SqliteRow,
) -> Result<bool> {
    let a = row.get::<&str, _>("asset");
    let mut g = Grant::new(
        &u.id,
        u.until,
        objects::asset_key(u, a, row.get("wrapped"))?,
    );
    g.cancel = u.cancel.child_token();
    let t = Task {
        app,
        a,
        g: &g,
        orig: Object {
            v: row.get("id"),
            size: row.get::<i64, _>("size") as u64,
            wrapped: row.get("file_key"),
        },
    };
    let data = t.image_bytes().await?;
    let out = tokio::task::spawn_blocking(move || yo_media::picture(data, false)).await??;
    g.check()?;
    let changed = out.thumb.len() as i64 * 2 < row.get::<i64, _>("thumb_size");
    if let Some(bytes) = out.reading {
        t.save("reading", "image/webp", &bytes, None).await?;
    }
    if changed {
        t.save("thumb", "image/webp", &out.thumb, Some(row.get("thumb")))
            .await?;
    }
    Ok(changed)
}
