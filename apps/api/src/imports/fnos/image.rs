use super::{
    Permit,
    paths::{self, FnosRef},
};
use crate::{
    http::error::{Result, bad, expired},
    imports::{settings::ImageSettings, upload},
    jobs::{self, Grant, Resources},
    state::App,
};
use axum::body::Bytes;
use std::{io::Read, sync::Arc};
use tokio::sync::OwnedSemaphorePermit;

const CHANGED: &str = "源文件已变更或不可读";

fn check_file(file: &std::fs::File, stamp: &str) -> Result<u64> {
    let meta = file.metadata().map_err(|_| bad(CHANGED))?;
    if !meta.is_file() || paths::stamp(&meta) != stamp {
        return Err(bad(CHANGED));
    }
    Ok(meta.len())
}

// Re-walk from the authorized root as well as checking the pinned descriptor.
// The file's own timestamps need not change when its parent moves.
fn check_location(
    file: &std::fs::File,
    source: &FnosRef,
    roots: &paths::Roots,
    stamp: &str,
) -> Result<()> {
    check_file(file, stamp)?;
    let current = source.open(roots).map_err(|_| bad(CHANGED))?;
    check_file(&current, stamp)?;
    Ok(())
}

// Check at dispatch AND in the blocking pool. Only a single bounded read
// can be in flight per descriptor when a cancellation arrives.
async fn read_block<T: Send + 'static>(
    app: &App,
    p: &Permit,
    source: &FnosRef,
    op: impl FnOnce(paths::Roots, &dyn Fn() -> Result<()>) -> Result<T> + Send + 'static,
) -> Result<T> {
    p.check()?;
    let roots = paths::roots(&p.owner, p.epoch).await?;
    if !roots.contains_key(&source.root) {
        return Err(crate::http::error::conflict(
            "请在 fnOS 应用设置中添加允许访问的路径",
        ));
    }
    let guard = app.fnos.reads.clone().read_owned().await;
    let stop = p.cancel.clone();
    let deadline = p.deadline;
    let end = p.end;
    let value = tokio::task::spawn_blocking(move || {
        let _guard = guard;
        let check = || {
            if stop.is_cancelled()
                || tokio::time::Instant::now() >= deadline
                || crate::state::now() >= end
            {
                return Err(expired());
            }
            Ok(())
        };
        check()?;
        op(roots, &check)
    })
    .await??;
    p.check()?;
    Ok(value)
}

async fn read(
    app: &App,
    p: &Permit,
    source: &FnosRef,
    stamp: &str,
) -> Result<(Bytes, Arc<OwnedSemaphorePermit>)> {
    let location = source.clone();
    let expected = stamp.to_owned();
    let (mut file, size, mut bytes) = read_block(app, p, source, move |roots, check| {
        let mut file = location.open(&roots).map_err(|_| bad(CHANGED))?;
        let size = check_file(&file, &expected)?;
        if size > 128 << 20 {
            return Err(bad("单个文件过大"));
        }
        let mut bytes = vec![0; size.min(65536) as usize];
        check()?;
        file.read_exact(&mut bytes).map_err(|_| bad(CHANGED))?;
        Ok((file, size, bytes))
    })
    .await?;
    let pixels = yo_media::image_pixels(&bytes);
    let memory = tokio::select! {
        _=p.cancel.cancelled()=>return Err(expired()),
        m=app.resources.reserve(pixels,size,false)=>m,
    };
    if Resources::decode_budget(&memory, size) == 0 {
        return Err(yo_media::Failure::ImageTooLarge.into());
    }
    bytes.reserve_exact(size as usize - bytes.len());
    while bytes.len() < size as usize {
        let location = source.clone();
        let expected = stamp.to_owned();
        (file, bytes) = read_block(app, p, source, move |roots, check| {
            check_location(&file, &location, &roots, &expected)?;
            let pos = bytes.len();
            bytes.resize((pos + 1024 * 1024).min(size as usize), 0);
            check()?;
            file.read_exact(&mut bytes[pos..])
                .map_err(|_| bad(CHANGED))?;
            Ok((file, bytes))
        })
        .await?;
    }
    let location = source.clone();
    let expected = stamp.to_owned();
    read_block(app, p, source, move |roots, _| {
        check_location(&file, &location, &roots, &expected)
    })
    .await?;
    Ok((Bytes::from(bytes), memory))
}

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
    struct Active<'a>(&'a App, &'a str);
    impl Drop for Active<'_> {
        fn drop(&mut self) {
            self.0.fnos.active_images.lock().unwrap().remove(self.1);
        }
    }
    app.fnos
        .active_images
        .lock()
        .unwrap()
        .insert(a.to_owned(), p.owner.clone());
    let _active = Active(app, a);
    let (data, memory) = read(app, p, &source, &stamp).await?;
    let Some(("image", mime)) = upload::detect(&data[..data.len().min(4096)]) else {
        return Err(bad("暂不支持此文件格式"));
    };
    jobs::direct::prepare(app, &g, a, mime, data, settings, memory).await
}

#[cfg(unix)]
#[test]
fn pinned_file_outside_current_grant_is_rejected() {
    use std::fs;
    let dir = tempfile::tempdir().unwrap();
    let allowed = dir.path().join("allowed");
    let nested = allowed.join("nested");
    fs::create_dir_all(&nested).unwrap();
    fs::write(nested.join("a.png"), b"synthetic").unwrap();
    let roots = paths::Roots::from([("root".into(), allowed)]);
    let source = FnosRef {
        root: "root".into(),
        path: "nested/a.png".into(),
    };
    let file = source.open(&roots).unwrap();
    let stamp = paths::stamp(&file.metadata().unwrap());
    check_location(&file, &source, &roots, &stamp).unwrap();
    fs::rename(&nested, dir.path().join("moved")).unwrap();
    assert!(check_location(&file, &source, &roots, &stamp).is_err());
    fs::create_dir(&nested).unwrap();
    fs::write(nested.join("a.png"), b"synthetic").unwrap();
    assert!(check_location(&file, &source, &roots, &stamp).is_err());
}
