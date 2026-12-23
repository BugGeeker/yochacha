// No NAS handle or path crosses into the codec. All files in this bundle
// stay in the staging journal until a single transaction registers them.
use super::{App, Grant, JobOutcome, Object, Task};
use crate::jobs::Reservation;
use crate::{
    http::error::{Result, bad},
    imports::settings::ImageSettings,
    jobs::covers,
    objects,
    state::Tx,
};
use axum::body::Bytes;
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::sync::Arc;

pub(crate) async fn prepare(
    app: &App,
    g: &Grant,
    a: &str,
    mime: &str,
    input: (Bytes, Arc<Reservation>),
    settings: ImageSettings,
    trace: Arc<crate::jobs::Trace>,
) -> Result<()> {
    let (data, memory) = input;
    let size = data.len() as u64;
    let task = Task {
        trace: Some(trace),
        app,
        g,
        a,
        orig: Object {
            size,
            v: String::new(),
            wrapped: None,
        },
    };
    let rendered = task
        .render(
            mime,
            settings,
            Default::default(),
            Some((data.clone(), memory)),
        )
        .await?;
    let out = rendered.picture;
    let (bytes, format, kind, dimensions) = match &out.output {
        Some((bytes, format)) => (
            bytes.as_slice(),
            *format,
            JobOutcome::converted(*format == mime, out.resized),
            (out.width, out.height),
        ),
        None => (
            data.as_ref(),
            mime,
            JobOutcome::Kept,
            rendered.source_size.unwrap_or((out.width, out.height)),
        ),
    };
    let analysis = covers::analyze(out.thumb.clone()).await?;
    let mut files = vec![
        ("candidate", format, bytes),
        ("thumb", "image/webp", &out.thumb[..]),
    ];
    if let Some(reader) = &out.reading {
        files.push(("reader960", "image/webp", reader))
    };
    let mut staged = Vec::new();
    let result = async {
        let mut bundle = Vec::new();
        for (purpose, format, bytes) in files {
            task.stage(crate::jobs::JobStage::Writing);
            let (v, wrapped, mut writer) = task.writer().await?;
            staged.push(v.clone());
            writer.push(bytes).await?;
            let digest = writer.checksum();
            let obj = Object {
                v,
                wrapped,
                size: writer.finish().await?,
            };
            task.stage(crate::jobs::JobStage::Verifying);
            task.verify_bytes(&obj, bytes).await?;
            if format == "image/avif" && out.output.is_some() {
                task.input(&obj, "mov")
                    .await?
                    .validate_avif(dimensions)
                    .await?;
            }
            bundle.push((purpose, format, obj, digest));
        }
        let _gate = app.gate.lock().await;
        g.check()?;
        let mut tx = app.transaction().await?;
        sqlx::query(
            "UPDATE assets SET original_size=?,width=?,height=?,duration=0
             WHERE id=? AND owner=? AND visible=0 AND original_size IS NULL RETURNING id",
        )
        .bind(size as i64)
        .bind(dimensions.0)
        .bind(dimensions.1)
        .bind(a)
        .bind(&g.owner)
        .fetch_one(&mut *tx)
        .await?;
        let mut analysis = Some(analysis);
        for (purpose, format, obj, digest) in bundle {
            sqlx::query(
                "INSERT INTO variants(id,asset,purpose,mime,size,wrapped,verified)
                 VALUES(?,?,?,?,?,?,1)",
            )
            .bind(&obj.v)
            .bind(a)
            .bind(purpose)
            .bind(format)
            .bind(obj.size as i64)
            .bind(obj.wrapped)
            .execute(&mut *tx)
            .await?;
            sqlx::query("INSERT INTO integrity VALUES(?,?)")
                .bind(&obj.v)
                .bind(digest)
                .execute(&mut *tx)
                .await?;
            if purpose == "thumb"
                && let Some(stats) = analysis.take()
            {
                covers::record(&mut tx, &obj.v, stats, "ready").await?;
            }
            objects::published(&mut tx, &obj.v).await?;
        }
        sqlx::query("INSERT INTO fnos_ready(asset,outcome,notice) VALUES(?,?,?)")
            .bind(a)
            .bind(kind)
            .bind(out.fallback)
            .execute(&mut *tx)
            .await?;
        g.check()?;
        tx.commit().await?;
        Ok(())
    }
    .await;
    if result.is_err() {
        // An uncertain COMMIT must never cause a referenced object to be unlinked.
        for v in staged {
            objects::discard_staged(app, &v).await;
        }
    }
    result
}

// A temporary I/O failure should pause recovery without losing verified work.
fn read_error(error: yo_storage::Error) -> crate::http::error::Error {
    use std::io::ErrorKind;
    match &error {
        yo_storage::Error::Io(e)
            if !matches!(e.kind(), ErrorKind::NotFound | ErrorKind::UnexpectedEof) =>
        {
            error.into()
        }
        _ => bad("输出验证失败"),
    }
}

// Only a resumed import needs another read. A fresh bundle was already
// compared byte-for-byte against the encoder output before registration.
pub(crate) async fn recheck(app: &App, g: &Grant, a: &str) -> Result<()> {
    let rows = sqlx::query(
        "SELECT v.id,v.wrapped,v.size,v.purpose,v.verified,i.digest
         FROM fnos_ready d JOIN variants v ON v.asset=d.asset
         LEFT JOIN integrity i ON i.id=v.id WHERE d.asset=?",
    )
    .bind(a)
    .fetch_all(&app.db)
    .await?;
    for purpose in ["thumb", "candidate"] {
        if !rows.iter().any(|r| r.get::<&str, _>("purpose") == purpose) {
            return Err(bad("输出验证失败"));
        }
    }
    for r in rows {
        let Some(expected) = r.get::<Option<Vec<u8>>, _>("digest") else {
            return Err(bad("输出验证失败"));
        };
        if !r.get::<bool, _>("verified") {
            return Err(bad("输出验证失败"));
        }
        g.check()?;
        let id = r.get::<&str, _>("id");
        let size = r.get::<i64, _>("size") as u64;
        let key = objects::file_key(a, id, g.key.as_ref(), r.get("wrapped"))?;
        let mut file = app.store.read(id, key, size).await.map_err(read_error)?;
        let mut hash = Sha256::new();
        let mut pos = 0;
        while pos < size {
            g.check()?;
            let part = file.part(pos, size - 1).await.map_err(read_error)?;
            if part.is_empty() {
                return Err(bad("输出验证失败"));
            }
            pos += part.len() as u64;
            hash.update(part);
        }
        if hash.finalize()[..] != expected {
            return Err(bad("输出验证失败"));
        }
    }
    Ok(())
}

pub(crate) async fn publish(tx: &mut Tx<'_>, a: &str) -> Result<()> {
    sqlx::query("UPDATE variants SET purpose='main' WHERE asset=? AND purpose='candidate' AND verified=1 RETURNING id").bind(a).fetch_one(&mut **tx).await?;
    sqlx::query("UPDATE assets SET visible=1 WHERE id=? AND visible=0 RETURNING id")
        .bind(a)
        .fetch_one(&mut **tx)
        .await?;
    sqlx::query("INSERT INTO jobs(asset,state,progress,attempt,updated,notice,outcome) SELECT asset,'done',100,1,?,notice,outcome FROM fnos_ready WHERE asset=? RETURNING asset").bind(crate::state::now()).bind(a).fetch_one(&mut **tx).await?;
    sqlx::query("DELETE FROM fnos_ready WHERE asset=?")
        .bind(a)
        .execute(&mut **tx)
        .await?;
    sqlx::query("INSERT OR REPLACE INTO cover_queue(collection) SELECT i.collection FROM collection_items i JOIN collections c ON c.id=i.collection WHERE i.asset=? AND c.cover IS NULL").bind(a).execute(&mut **tx).await?;
    Ok(())
}

#[test]
fn recovery_keeps_bundles_during_temporary_io_errors() {
    use std::io::ErrorKind;
    let error = |kind| read_error(yo_storage::Error::Io(std::io::Error::from(kind)));
    assert!(error(ErrorKind::PermissionDenied).0.is_server_error());
    assert!(error(ErrorKind::TimedOut).0.is_server_error());
    assert_eq!(error(ErrorKind::NotFound), bad("输出验证失败"));
    assert_eq!(read_error(yo_storage::Error::Invalid), bad("输出验证失败"));
}
