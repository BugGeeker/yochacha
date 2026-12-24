//! A ready server task describes a file managed by the operator. This module
//! may forget that task, but never unlinks archives or temporary files.
use super::{Control, invalid, sync_dir, uuid};
use crate::{http::error::Result, state::id};
use sqlx::Row;
use std::{
    collections::{HashMap, HashSet},
    io::ErrorKind,
    path::Path,
};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncWriteExt},
};

const MARKER: &str = ".yochacha-directory";
const INTERVAL: i64 = 600;

pub(super) async fn inventory(c: &Control) -> Result<HashMap<String, u64>> {
    if !fs::symlink_metadata(&c.formal).await?.is_dir() {
        return Err(invalid());
    }
    let mut dir = fs::read_dir(&c.formal).await?;
    let mut files = HashMap::new();
    while let Some(f) = dir.next_entry().await? {
        if let Some(name) = f.file_name().to_str().and_then(|n| n.strip_suffix(".ycb"))
            && uuid(name).is_ok()
        {
            let meta = f.metadata().await?;
            if meta.is_file() {
                files.insert(name.to_owned(), meta.len());
            }
        }
    }
    Ok(files)
}

pub(super) async fn marker(c: &Control) -> Option<String> {
    let path = c.formal.join(MARKER);
    let m = fs::symlink_metadata(&path).await.ok()?;
    if !m.is_file() || m.len() != 36 || !fs::symlink_metadata(&c.formal).await.ok()?.is_dir() {
        return None;
    }
    let mut opts = fs::File::options();
    opts.read(true);
    #[cfg(unix)]
    opts.custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32);
    let mut value = String::new();
    opts.open(path)
        .await
        .ok()?
        .take(37)
        .read_to_string(&mut value)
        .await
        .ok()?;
    uuid(&value).ok()?;
    Some(value)
}

// Bind only after observing the published regular file. In particular, never
// bless an empty directory just because startup recreated a missing mount.
pub(super) async fn bind(c: &Control, task: &str, size: u64) -> Result<()> {
    uuid(task)?;
    let path = c.formal.join(format!("{task}.ycb"));
    let m = fs::symlink_metadata(&path).await?;
    if !m.is_file() || m.len() != size || !fs::symlink_metadata(&c.formal).await?.is_dir() {
        return Err(invalid());
    }
    if marker(c).await.is_none() {
        let mut f = fs::File::create_new(c.formal.join(MARKER)).await?;
        f.write_all(id().as_bytes()).await?;
        f.sync_all().await?;
        sync_dir(&c.formal).await?;
    }
    let token = marker(c).await.ok_or_else(invalid)?;
    let m = fs::symlink_metadata(path).await?;
    if !m.is_file() || m.len() != size {
        return Err(invalid());
    }
    sqlx::query(
        "INSERT OR IGNORE INTO server_records(task,directory)
        SELECT id,? FROM tasks WHERE id=? AND library=? AND kind='server' AND phase IN ('packing','ready')",
    )
    .bind(token)
    .bind(task)
    .bind(&c.generation)
    .execute(&c.db)
    .await?;
    Ok(())
}

pub(super) async fn absent(path: &Path) -> bool {
    matches!(fs::symlink_metadata(path).await,Err(e) if e.kind()==ErrorKind::NotFound)
}

async fn snapshots(c: &Control) -> Result<HashSet<String>> {
    let mut ids = HashSet::new();
    for (dir, prefix) in [(c.temp.clone(), "snapshot-"), (c.media(), ".yo-snapshot-")] {
        let mut entries = fs::read_dir(dir).await?;
        while let Some(entry) = entries.next_entry().await? {
            if let Some((task, _)) = entry
                .file_name()
                .to_str()
                .and_then(|s| s.strip_prefix(prefix))
                .and_then(|s| s.rsplit_once('-'))
            {
                ids.insert(task.to_owned());
            }
        }
    }
    Ok(ids)
}

async fn confirmed_absent(c: &Control, directory: &str, task: &str) -> bool {
    absent(&c.formal.join(format!("{task}.ycb"))).await
        && absent(&c.formal.join(format!("{task}.part"))).await
        && absent(&c.temp.join(format!("{task}.part"))).await
        && marker(c).await.as_deref() == Some(directory)
}

async fn reset_checks(c: &Control, task: &str) -> Result<()> {
    sqlx::query("UPDATE server_records SET checks=0,checked=0 WHERE task=?")
        .bind(task)
        .execute(&c.db)
        .await?;
    Ok(())
}

// Called only under the exclusive backup lease. The poll clock is independent
// of tasks.updated so rechecks cannot alter ordering or trigger temporary expiry.
pub(super) async fn sweep(c: &Control, now: i64) -> Result<()> {
    let rows = sqlx::query(
        "SELECT t.id,t.total,r.directory,r.checks,r.checked
        FROM tasks t LEFT JOIN server_records r ON r.task=t.id
        WHERE t.library=? AND t.kind='server' AND t.phase='ready'",
    )
    .bind(&c.generation)
    .fetch_all(&c.db)
    .await?;
    if rows.is_empty() {
        return Ok(());
    }
    let token = marker(c).await;
    let files = inventory(c).await.ok();
    let mut pending = None;
    for row in rows {
        let task: &str = row.get("id");
        uuid(task)?;
        let Some(directory) = row.get::<Option<&str>, _>("directory") else {
            let size = row.get::<i64, _>("total") as u64;
            if files.as_ref().and_then(|f| f.get(task)) == Some(&size)
                && bind(c, task, size).await.is_err()
            {
                tracing::warn!("暂时无法核实服务器备份目录");
            }
            continue;
        };
        let checks: i64 = row.get("checks");
        let last: i64 = row.get("checked");
        if token.as_deref() != Some(directory)
            || files.as_ref().is_none_or(|f| f.contains_key(task))
            || !confirmed_absent(c, directory, task).await
            || now < last
        {
            if checks != 0 {
                reset_checks(c, task).await?;
            }
            continue;
        }
        if checks > 0 && now - last < INTERVAL {
            continue;
        }
        if checks < 2 {
            sqlx::query("UPDATE server_records SET checks=checks+1,checked=? WHERE task=?")
                .bind(now)
                .bind(task)
                .execute(&c.db)
                .await?;
            continue;
        }
        if pending.is_none() {
            pending = Some(snapshots(c).await);
        }
        if !matches!(&pending, Some(Ok(ids)) if !ids.contains(task))
            || c.paused()
            || !confirmed_absent(c, directory, task).await
        {
            reset_checks(c, task).await?;
            continue;
        }
        sqlx::query(
            "DELETE FROM tasks WHERE id=? AND library=? AND kind='server' AND phase='ready'",
        )
        .bind(task)
        .bind(&c.generation)
        .execute(&c.db)
        .await?;
    }
    // An inaccessible snapshot directory invalidates this observation. Finish
    // resetting the other candidates before reporting the scan error.
    if let Some(Err(e)) = pending {
        return Err(e);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn missing_archive_requires_three_confirmations_in_the_same_directory() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let c = Control::init(
            temp.path().into(),
            temp.path().join("media"),
            Default::default(),
        )
        .await?;
        let task = c.new_task("admin", "server", "ready").await?;
        c.progress(&task, "ready", 3, 3).await?;
        let other = c.new_task("admin", "server", "ready").await?;
        let file = c.formal.join(format!("{task}.ycb"));
        fs::write(&file, "abc").await?;
        sweep(&c, 1).await?; // bind a pre-upgrade task only after seeing the file
        let token = marker(&c).await.unwrap();
        let moved = c.root.join("offline");
        fs::rename(&c.formal, &moved).await?;
        fs::create_dir(&c.formal).await?;
        fs::write(c.formal.join(MARKER), id()).await?;
        for n in 1..=3 {
            sweep(&c, n * INTERVAL).await?;
        }
        c.task("admin", &task).await?;
        fs::rename(&c.formal, c.root.join("replacement")).await?;
        fs::rename(&moved, &c.formal).await?;
        assert_eq!(marker(&c).await.unwrap(), token);
        fs::remove_file(&file).await?;
        for n in 4..=5 {
            sweep(&c, n * INTERVAL).await?;
        }
        fs::write(&file, "abc").await?;
        sweep(&c, 6 * INTERVAL).await?;
        assert_eq!(fs::read(&file).await?, b"abc");
        fs::remove_file(&file).await?;
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(c.root.join("unknown"), &file)?;
            for n in 7..=9 {
                sweep(&c, n * INTERVAL).await?;
            }
            c.task("admin", &task).await?;
            fs::remove_file(&file).await?;
        }
        for t in [6000, 6001, 6600, 6601] {
            sweep(&c, t).await?;
        }
        c.task("admin", &task).await?;
        let snapshot = c.temp.join(format!("snapshot-{task}-abc123"));
        fs::create_dir(&snapshot).await?;
        sweep(&c, 7200).await?;
        c.task("admin", &task).await?;
        fs::remove_dir(snapshot).await?;
        for t in [7800, 8400] {
            sweep(&c, t).await?;
        }
        c.task("admin", &task).await?;
        let part = c.temp.join(format!("{task}.part"));
        fs::write(&part, "partial").await?;
        sweep(&c, 9000).await?;
        fs::remove_file(part).await?;
        for t in [9600, 10200] {
            sweep(&c, t).await?;
        }
        c.task("admin", &task).await?;
        let offline = c.root.join("media-offline");
        fs::rename(c.media(), &offline).await?;
        assert!(sweep(&c, 10800).await.is_err());
        fs::rename(offline, c.media()).await?;
        for t in [11400, 12000] {
            sweep(&c, t).await?;
        }
        c.task("admin", &task).await?;
        sweep(&c, 12600).await?;
        assert!(c.task("admin", &task).await.is_err());
        c.task("admin", &other).await?; // never verified
        fs::write(&file, "abc").await?;
        assert_eq!(inventory(&c).await?.get(&task), Some(&3));
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM server_records")
                .fetch_one(&c.db)
                .await?,
            0
        );
        Ok(())
    }
}
