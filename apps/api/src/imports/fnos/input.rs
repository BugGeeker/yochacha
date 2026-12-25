use super::{
    Permit,
    paths::{self, FnosRef},
};
use crate::jobs::Reservation;
use crate::{
    http::error::{Result, bad, expired},
    jobs::Resources,
    state::App,
};
use axum::body::Bytes;
use std::{fs::File, io::Read, sync::Arc};

const CHANGED: &str = "源文件已变更或不可读";

fn open_input(source: &FnosRef, roots: &paths::Roots) -> Result<std::fs::File> {
    source.input(roots).map_err(|e| {
        if e.0 == axum::http::StatusCode::CONFLICT {
            e
        } else {
            bad(CHANGED)
        }
    })
}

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
    let current = open_input(source, roots)?;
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

pub(super) async fn image(
    app: &App,
    p: &Permit,
    source: &FnosRef,
    stamp: &str,
    settings: &crate::imports::settings::ImageSettings,
    trace: &crate::jobs::Trace,
) -> Result<(Bytes, Arc<Reservation>)> {
    let location = source.clone();
    let expected = stamp.to_owned();
    let (mut file, size, mut bytes) = read_block(app, p, source, move |roots, check| {
        let mut file = open_input(&location, &roots)?;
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
    let pixels = yo_media::image_hint(&bytes);
    trace.set(crate::jobs::JobStage::WaitingResources);
    let memory = p
        .wait(
            app,
            app.resources
                .reserve_picture(pixels, size, settings, Some(trace)),
        )
        .await??;
    if Resources::decode_budget(&memory, size) == 0 {
        return Err(memory.failure(yo_media::Failure::ImageTooLarge));
    }
    trace.set(crate::jobs::JobStage::Reading);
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

// A pinned descriptor alone survives a directory move out of the grant.
// Revalidate the location and the grant before each bounded video/PDF read.
fn copy_block(
    file: Option<File>,
    source: &FnosRef,
    roots: &paths::Roots,
    expected: &str,
    offset: u64,
    check: &dyn Fn() -> Result<()>,
) -> Result<(File, Bytes, bool)> {
    let mut file = match file {
        Some(file) => {
            check_location(&file, source, roots, expected)?;
            file
        }
        None => open_input(source, roots)?,
    };
    let size = check_file(&file, expected)?;
    let remaining = size.checked_sub(offset).ok_or_else(|| bad(CHANGED))?;
    let mut buf = vec![0; remaining.min(1024 * 1024) as usize];
    check()?;
    file.read_exact(&mut buf).map_err(|_| bad(CHANGED))?;
    let last = offset + buf.len() as u64 == size;
    if last {
        check_location(&file, source, roots, expected)?;
    }
    Ok((file, Bytes::from(buf), last))
}

pub(super) fn stream<'a>(
    app: &'a App,
    p: &'a Permit,
    source: FnosRef,
    stamp: String,
) -> impl futures_util::Stream<Item = Result<Bytes>> + 'a {
    async_stream::try_stream! {
        let mut file = None;
        let mut offset = 0;
        loop {
            let location = source.clone();
            let expected = stamp.clone();
            let (next, bytes, last) = read_block(app, p, &source, move |roots, check| {
                copy_block(file, &location, &roots, &expected, offset, check)
            }).await?;
            file = Some(next);
            offset += bytes.len() as u64;
            yield bytes;
            if last { break; }
        }
    }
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

#[cfg(unix)]
#[test]
fn streaming_stops_if_source_directory_moves_between_blocks() {
    use std::fs;
    let dir = tempfile::tempdir().unwrap();
    let allowed = dir.path().join("allowed");
    let nested = allowed.join("sub");
    fs::create_dir_all(&nested).unwrap();
    let path = nested.join("video.mp4");
    fs::write(&path, vec![1; 1024 * 1024 + 7]).unwrap();
    let roots = paths::Roots::from([("root".into(), allowed)]);
    let source = FnosRef {
        root: "root".into(),
        path: "sub/video.mp4".into(),
    };
    let expected = paths::stamp(&fs::metadata(&path).unwrap());
    let (file, bytes, last) = copy_block(None, &source, &roots, &expected, 0, &|| Ok(())).unwrap();
    assert!(!last);
    fs::rename(&nested, dir.path().join("moved")).unwrap();
    assert_eq!(
        copy_block(
            Some(file),
            &source,
            &roots,
            &expected,
            bytes.len() as u64,
            &|| Ok(())
        )
        .unwrap_err(),
        crate::http::error::conflict("源目录不可访问")
    );
}
