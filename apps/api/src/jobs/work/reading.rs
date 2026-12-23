use super::{Grant, Object, Task};
use crate::{auth::User, http::error::Result, state::App};
use futures_util::FutureExt;
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::collections::VecDeque;
use yo_crypto::Key;

// Existing libraries are filled on demand. Do not scan the library, queue
// work behind imports, or make the first request wait for a transcode.
pub(crate) fn fill_reading(
    app: &App,
    u: &User,
    asset: &str,
    main: &str,
    key: Option<Key>,
    damaged: Option<String>,
) {
    let Ok(mut skips) = app.reading_skips.clone().try_lock_owned() else {
        return;
    };
    let Ok(access) = app.backup.access.clone().try_read_owned() else {
        return;
    };
    if app.backup.paused() || skips.iter().any(|v| v == main) {
        return;
    }
    let mut grant = Grant::new(&u.id, u.deadline(), key);
    grant.cancel = u.cancel.child_token();
    let (app, asset, main) = (app.clone(), asset.to_owned(), main.to_owned());
    tokio::spawn(async move {
        let _access = access;
        let _ = build(&app, &grant, &asset, &main, damaged.as_deref(), &mut skips).await;
    });
}

async fn build(
    app: &App,
    g: &Grant,
    a: &str,
    main: &str,
    damaged: Option<&str>,
    skips: &mut VecDeque<String>,
) -> Result<()> {
    g.check()?;
    let Some(row) = sqlx::query(
        "SELECT m.wrapped,m.size,i.digest,a.width*a.height pixels FROM variants m
         JOIN assets a ON a.id=m.asset JOIN integrity i ON i.id=m.id
         WHERE a.id=? AND a.owner=? AND a.visible=1 AND m.id=? AND m.purpose='main'
           AND m.verified=1 AND m.mime='image/jpeg' AND m.size BETWEEN 65536 AND 8388608
           AND a.width>=1280 AND a.width*a.height BETWEEN 1 AND 12000000
           AND NOT EXISTS(SELECT 1 FROM legacy_media WHERE asset=a.id)
           AND NOT EXISTS(SELECT 1 FROM variants WHERE asset=a.id AND purpose='reader960' AND id<>?)",
    )
    .bind(a)
    .bind(&g.owner)
    .bind(main)
    .bind(damaged.unwrap_or_default())
    .fetch_optional(&app.db)
    .await?
    else {
        return Ok(());
    };
    let task = Task {
        trace: None,
        app,
        g,
        a,
        orig: Object {
            v: main.to_owned(),
            wrapped: row.get("wrapped"),
            size: row.get::<i64, _>("size") as u64,
        },
    };
    if app.resources.pressure() {
        return Ok(());
    }
    let Some(Ok(permit)) = app
        .resources
        .reserve(
            Some(row.get::<i64, _>("pixels") as u64),
            task.orig.size,
            false,
        )
        .now_or_never()
    else {
        return Ok(());
    };
    let budget = crate::jobs::Resources::decode_budget(&permit, task.orig.size);
    // Do not put a temporary lack of memory in the permanent skip cache.
    if budget < (row.get::<i64, _>("pixels") as u64) * 3 {
        return Ok(());
    }
    let data = task.image_bytes().await?;
    if row.get::<&[u8], _>("digest") != &Sha256::digest(&data)[..] {
        return Ok(());
    }
    let preview = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        yo_media::reading_preview_with_budget(&data, budget)
    })
    .await?;
    if let Some(data) = preview {
        task.save("reader960", "image/webp", &data, damaged).await?;
        // Publication retired exactly this immutable version under the gate.
        // Existing leases or a failed unlink leave it in staging for startup.
        if let Some(id) = damaged
            && !app.readers.lock().unwrap().contains_key(id)
        {
            let _ = crate::objects::discard(app, id).await;
        }
    } else {
        // Avoid decoding ICC or poorly compressible JPEGs on every visit.
        // Never suppress retries for transient I/O, pressure or grant errors.
        if skips.len() >= 1024 {
            skips.pop_front();
        }
        skips.push_back(main.to_owned());
    }
    Ok(())
}
