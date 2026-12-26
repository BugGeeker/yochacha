use super::{Grant, Object, Task};
use crate::{auth::User, http::error::Result, objects::asset_key, state::App};
use sqlx::Row;

// Rebuild only the cache from the published file. Never run an import again.
pub(in crate::jobs) async fn repair(
    app: &App,
    u: &User,
    retired: &mut Vec<String>,
    backlogged: bool,
) -> Result<bool> {
    let join = crate::jobs::queue_join(backlogged);
    let Some(row) = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT a.id,a.wrapped,m.id version,m.wrapped file_key,m.mime,m.size,t.id old
      FROM preview_repairs r {join} assets a ON a.id=r.asset
      {join} variants m ON m.asset=a.id AND m.purpose='main' AND m.verified=1
      LEFT JOIN variants t ON t.asset=a.id AND t.purpose='thumb'
      WHERE r.failed=0 AND a.owner=? AND a.visible=1 LIMIT 1"
    )))
    .bind(&u.id)
    .fetch_optional(&app.db)
    .await?
    else {
        return Ok(false);
    };
    let a: &str = row.get("id");
    let old: Option<&str> = row.get("old");
    let mime: &str = row.get("mime");
    let mut g = Grant::new(&u.id, u.deadline(), asset_key(u, a, row.get("wrapped"))?);
    g.cancel = u.cancel.child_token();
    let task = Task {
        trace: None,
        app,
        g: &g,
        a,
        orig: Object {
            v: row.get("version"),
            wrapped: row.get("file_key"),
            size: row.get::<i64, _>("size") as u64,
        },
    };
    let result = async {
        let thumb = if mime == "application/pdf" {
            task.pdf_thumb().await?
        } else if mime.starts_with("video/") {
            let input = task
                .input(
                    &task.orig,
                    if mime == "video/webm" || mime == "video/x-matroska" {
                        "matroska"
                    } else {
                        "mov"
                    },
                )
                .await?;
            input.poster(input.probe().await?.duration).await?.0
        } else if mime == "image/avif" {
            let data = task.input(&task.orig, "mov").await?.still().await?;
            tokio::task::spawn_blocking(move || yo_media::thumbnail(&data))
                .await??
                .2
        } else {
            task.source_thumbnail().await?.2
        };
        task.save("thumb", "image/webp", &thumb, old).await
    }
    .await;
    u.check()?;
    if matches!(result, Err(crate::jobs::resources::LOW_MEMORY)) {
        return Err(crate::jobs::resources::LOW_MEMORY);
    }
    if result.is_err() {
        let mut tx = app.transaction().await?;
        sqlx::query("UPDATE preview_repairs SET failed=1 WHERE asset=?")
            .bind(a)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
    } else if let Some(id) = old {
        retired.push(id.to_owned());
    }
    Ok(true)
}
