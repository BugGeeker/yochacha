//! Keep the library and prefix directories pinned during every operation.
//! The on-disk name is independent of the original ID used for authentication.
use crate::{Error, Result, Store};
#[cfg(unix)]
mod unix;
#[cfg(unix)]
use unix::*;
#[cfg(windows)]
mod windows;
use std::{fs::File, io, path::Path, sync::Arc};
use uuid::Uuid;
#[cfg(windows)]
use windows::*;

const PREFIX: usize = 3;
pub const PREFIX_DIRS: u64 = 1 << (4 * PREFIX);

#[cfg(unix)]
pub(super) type Root = File;
#[cfg(windows)]
pub(super) type Root = tokio::sync::RwLock<Option<File>>;

fn optional<T>(r: io::Result<T>) -> io::Result<Option<T>> {
    match r {
        Ok(value) => Ok(Some(value)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn lookup<T>(root: &File, name: &str, op: impl Fn(&File, &str) -> io::Result<T>) -> io::Result<T> {
    let current = || op(&directory(root, name, false)?, name);
    if let Some(value) = optional(current())? {
        // Never serve an unrelated same-size plaintext file in a conflicting bucket.
        if optional(size(root, name))?.is_some() {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        return Ok(value);
    }
    // A rename may have occurred between the two lookups.
    match optional(op(root, name))? {
        Some(value) => Ok(value),
        None => current(),
    }
}

/// Also used by the independent, read-only CDN origin.
pub fn open_object(root: &File, id: Uuid) -> io::Result<File> {
    lookup(root, &id.simple().to_string(), read)
}

// Entries arrive in UUID order. Pin only the current private bucket, never
// cache live-library lookups across a migration or a generation switch.
#[derive(Default)]
struct Bucket(Option<(String, File)>);

impl Bucket {
    fn get(&mut self, name: &str, open: impl FnOnce() -> io::Result<File>) -> io::Result<&File> {
        let prefix = &name[..PREFIX];
        if self.0.as_ref().is_none_or(|(key, _)| key != prefix) {
            self.0 = Some((prefix.to_owned(), open()?));
        }
        Ok(&self.0.as_ref().unwrap().1)
    }
}

/// Blocking access to a fresh, sharded snapshot, independent of the live store.
pub struct SnapshotReader {
    root: File,
    bucket: Bucket,
}

impl SnapshotReader {
    pub fn open(path: &Path) -> io::Result<Self> {
        Ok(Self {
            root: open_root(path)?,
            bucket: Bucket::default(),
        })
    }
    pub fn file(&mut self, id: Uuid) -> io::Result<File> {
        let name = id.simple().to_string();
        if optional(size(&self.root, &name))?.is_some() {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        let dir = self
            .bucket
            .get(&name, || directory(&self.root, &name, false))?;
        read(dir, &name)
    }
}

pub(super) struct Pending {
    pub dir: File,
    name: Option<String>,
}

impl Pending {
    pub fn keep(&mut self) {
        self.name = None;
    }
}

// A cancelled caller can drop the result of spawn_blocking before it has
// constructed a Writer or inserted the staging row.
impl Drop for Pending {
    fn drop(&mut self) {
        if let Some(name) = self.name.as_deref() {
            let _ = unlink(&self.dir, name);
        }
    }
}

impl Store {
    pub async fn existing(path: &Path) -> Result<Self> {
        let path = path.to_owned();
        let fd = tokio::task::spawn_blocking(move || open_root(&path))
            .await
            .map_err(io::Error::other)??;
        #[cfg(windows)]
        let fd = Root::new(Some(fd));
        Ok(Self(Arc::new(fd)))
    }

    #[cfg(unix)]
    async fn root(&self) -> Result<Arc<File>> {
        Ok(self.0.clone())
    }

    #[cfg(windows)]
    async fn root(&self) -> Result<tokio::sync::OwnedRwLockReadGuard<Option<File>, File>> {
        tokio::sync::OwnedRwLockReadGuard::try_map(
            self.0.clone().read_owned().await,
            Option::as_ref,
        )
        .map_err(|_| Error::Invalid)
    }

    // The root denies FILE_SHARE_DELETE. Release it across all clones only
    // after the generation switch commits, waiting for active filesystem calls.
    #[cfg(windows)]
    pub async fn close(&self) {
        self.0.write().await.take();
    }

    async fn run<T: Send + 'static>(
        &self,
        id: &str,
        op: impl FnOnce(&File, &str) -> io::Result<T> + Send + 'static,
    ) -> Result<T> {
        let name = Uuid::parse_str(id)
            .map_err(|_| Error::Invalid)?
            .simple()
            .to_string();
        let root = self.root().await?;
        Ok(tokio::task::spawn_blocking(move || op(&root, &name))
            .await
            .map_err(io::Error::other)??)
    }

    pub(super) async fn begin(&self, id: &str) -> Result<(tokio::fs::File, Pending)> {
        self.run(id, |root, name| {
            if optional(size(root, name))?.is_some() {
                return Err(io::ErrorKind::AlreadyExists.into());
            }
            let dir = directory(root, name, true)?;
            let file = create(&dir, name)?;
            Ok((
                tokio::fs::File::from_std(file),
                Pending {
                    dir,
                    name: Some(name.to_owned()),
                },
            ))
        })
        .await
    }

    pub async fn open_raw(&self, id: &str) -> Result<tokio::fs::File> {
        Ok(tokio::fs::File::from_std(
            self.run(id, |root, name| lookup(root, name, read)).await?,
        ))
    }

    pub(super) async fn disk_size(&self, id: &str) -> Result<u64> {
        self.run(id, |root, name| lookup(root, name, size)).await
    }

    // The unpacker writes already authenticated archive bytes to a fresh, inactive library.
    pub async fn restore_file(&self, id: &str) -> Result<(tokio::fs::File, tokio::fs::File)> {
        let (file, mut pending) = self.begin(id).await?;
        let dir = pending.dir.try_clone()?;
        pending.keep();
        Ok((file, tokio::fs::File::from_std(dir)))
    }

    pub async fn delete(&self, id: &str) -> Result<()> {
        self.run(id, |root, name| {
            if let Some((dir, _)) = unique(root, name)? {
                let parent = dir.as_ref().unwrap_or(root);
                unlink(parent, name)?;
                fsync(parent)?;
            }
            Ok(())
        })
        .await
    }

    // Delete a batch of objects and sync their metadata once before returning.
    // Objects whose old and new paths both exist are reported and left untouched.
    pub async fn delete_batch(&self, ids: Vec<Uuid>) -> Result<Vec<Uuid>> {
        Ok(self.delete_batch_timed(ids).await?.0)
    }

    /// Report time in durability barriers separately from directory lookups and unlinks.
    pub async fn delete_batch_timed(
        &self,
        ids: Vec<Uuid>,
    ) -> Result<(Vec<Uuid>, std::time::Duration)> {
        #[cfg(any(target_os = "linux", target_os = "android"))]
        let sync = syncfs;
        #[cfg(not(any(target_os = "linux", target_os = "android")))]
        let sync = fsync;
        self.delete_batch_with(ids, sync).await
    }

    async fn delete_batch_with(
        &self,
        ids: Vec<Uuid>,
        sync: impl Fn(&File) -> io::Result<()> + Send + 'static,
    ) -> Result<(Vec<Uuid>, std::time::Duration)> {
        let root = self.root().await?;
        let result = tokio::task::spawn_blocking(move || {
            #[cfg(not(any(target_os = "linux", target_os = "android")))]
            let mut dirs = std::collections::BTreeMap::new();
            let mut conflicts = Vec::new();
            #[cfg(not(any(target_os = "linux", target_os = "android")))]
            let mut flat = false;
            for id in ids {
                let name = id.simple().to_string();
                match unique(&root, &name) {
                    Ok(Some((dir, _))) => {
                        unlink(dir.as_ref().unwrap_or(&root), &name)?;
                        #[cfg(not(any(target_os = "linux", target_os = "android")))]
                        match dir {
                            Some(dir) => {
                                dirs.insert(name[..PREFIX].to_owned(), dir);
                            }
                            None => flat = true,
                        }
                    }
                    Ok(None) => {
                        // A previous unlink may have succeeded before sync failed.
                        // Replay both possible parent directories on per-dir platforms.
                        #[cfg(not(any(target_os = "linux", target_os = "android")))]
                        {
                            flat = true;
                            if let Some(dir) = optional(directory(&root, &name, false))? {
                                dirs.insert(name[..PREFIX].to_owned(), dir);
                            }
                        }
                    }
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => conflicts.push(id),
                    Err(e) => return Err(e),
                }
            }
            let started = std::time::Instant::now();
            #[cfg(any(target_os = "linux", target_os = "android"))]
            sync(&root)?;
            #[cfg(not(any(target_os = "linux", target_os = "android")))]
            {
                for dir in dirs.into_values() {
                    sync(&dir)?;
                }
                if flat {
                    sync(&root)?;
                }
            }
            Ok::<_, io::Error>((conflicts, started.elapsed()))
        })
        .await
        .map_err(io::Error::other)??;
        Ok(result)
    }

    // Only for the retired base library. Its database is retained until all
    // batches are durable, so interrupted batches can safely be replayed.
    pub async fn retire_batch(&self, ids: Vec<Uuid>) -> Result<()> {
        let root = self.root().await?;
        tokio::task::spawn_blocking(move || -> io::Result<()> {
            let mut dirs = std::collections::BTreeMap::new();
            for id in ids {
                let name = id.simple().to_string();
                if let Some((dir, _)) = unique(&root, &name)? {
                    unlink(dir.as_ref().unwrap_or(&root), &name)?;
                    if let Some(dir) = dir {
                        dirs.insert(name[..PREFIX].to_owned(), dir);
                    }
                }
            }
            for (prefix, dir) in dirs {
                fsync(&dir)?;
                // Never recurse into a shared bucket or remove foreign entries.
                drop(dir);
                remove_bucket(&root, &prefix)?;
            }
            fsync(&root)?;
            Ok(())
        })
        .await
        .map_err(io::Error::other)??;
        Ok(())
    }

    pub async fn snapshot(&self, dest: &Store, id: &str, expected: u64) -> Result<()> {
        let id = Uuid::parse_str(id).map_err(|_| Error::Invalid)?;
        self.snapshot_batch(dest, vec![(id, expected)], || false)
            .await
    }

    /// Only for a disposable snapshot. Each batch is joined before the caller
    /// advances progress or releases the guard protecting source objects.
    pub async fn snapshot_batch(
        &self,
        dest: &Store,
        entries: Vec<(Uuid, u64)>,
        cancelled: impl Fn() -> bool + Send + 'static,
    ) -> Result<()> {
        if Arc::ptr_eq(&self.0, &dest.0) {
            return Err(Error::Invalid);
        }
        let root = self.root().await?;
        let dest = dest.root().await?;
        tokio::task::spawn_blocking(move || -> io::Result<()> {
            let mut bucket = Bucket::default();
            for (id, expected) in entries {
                if cancelled() {
                    return Err(io::ErrorKind::Interrupted.into());
                }
                let name = id.simple().to_string();
                let name = name.as_str();
                let (dir, len) = unique(&root, name)?.ok_or(io::ErrorKind::NotFound)?;
                if len != expected {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                let src = dir.as_ref().unwrap_or(&root);
                let dst = bucket.get(name, || snapshot_directory(&dest, name))?;
                if link(src, name, dst).is_err() {
                    let mut input = read(src, name)?;
                    let mut out = create(dst, name)?;
                    // Cross-device or unsupported hard links: keep large copies
                    // interruptible without buffering the entire object.
                    let mut copied = 0;
                    loop {
                        if cancelled() {
                            return Err(io::ErrorKind::Interrupted.into());
                        }
                        let mut chunk = io::Read::take(&mut input, crate::BLOCK as u64);
                        let n = io::copy(&mut chunk, &mut out)?;
                        copied += n;
                        if n < crate::BLOCK as u64 {
                            break;
                        }
                    }
                    if copied != expected {
                        return Err(io::ErrorKind::InvalidData.into());
                    }
                }
            }
            Ok(())
        })
        .await
        .map_err(io::Error::other)??;
        Ok(())
    }

    pub fn migration(&self) -> Migration<'_> {
        Migration {
            store: self,
            dirs: Default::default(),
        }
    }
}

// UUID-ordered pages usually touch just one bucket. Sync it once per batch,
// including replayed renames whose previous checkpoint did not commit.
pub struct Migration<'a> {
    store: &'a Store,
    dirs: std::collections::BTreeMap<String, File>,
}

impl Migration<'_> {
    /// Never emulate NOREPLACE with a check followed by an overwriting rename.
    pub async fn relocate(&mut self, id: &str, expected: u64) -> Result<bool> {
        let (prefix, dir, moved) = self
            .store
            .run(id, move |root, name| {
                let (current, len) = unique(root, name)?.ok_or(io::ErrorKind::NotFound)?;
                if len != expected || len == 0 {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                let moved = current.is_none();
                let dir = if let Some(dir) = current {
                    dir
                } else {
                    let dir = directory(root, name, true)?;
                    relocate(root, name, &dir)?;
                    dir
                };
                Ok((name[..PREFIX].to_owned(), dir, moved))
            })
            .await?;
        self.dirs.insert(prefix, dir);
        Ok(moved)
    }

    pub async fn sync(self) -> Result<()> {
        if self.dirs.is_empty() {
            return Ok(());
        }
        let root = self.store.root().await?;
        tokio::task::spawn_blocking(move || -> io::Result<()> {
            for dir in self.dirs.values() {
                fsync(dir)?;
            }
            fsync(&root)?;
            Ok(())
        })
        .await
        .map_err(io::Error::other)??;
        Ok(())
    }
}

// None for a missing object, None directory for the legacy location.
fn unique(root: &File, name: &str) -> io::Result<Option<(Option<File>, u64)>> {
    let old = optional(size(root, name))?;
    if let Some(dir) = optional(directory(root, name, false))?
        && let Some(len) = optional(size(&dir, name))?
    {
        if old.is_some() {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        return Ok(Some((Some(dir), len)));
    }
    Ok(old.map(|n| (None, n)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[cfg(unix)]
    use std::os::unix::fs::{MetadataExt, symlink};

    #[cfg(windows)]
    #[tokio::test]
    async fn retiring_a_generation_releases_the_pinned_directory_for_all_clones() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("retiring");
        let store = Store::init(&path).await.unwrap();
        let other = store.clone();
        let active = store.root().await.unwrap();
        assert!(fs::remove_dir(&path).is_err());
        assert!(
            tokio::time::timeout(std::time::Duration::ZERO, other.close())
                .await
                .is_err()
        );
        drop(active);
        store.close().await;
        other.close().await;
        fs::remove_dir(&path).unwrap();
        // A stale worker must never follow a reused path to its replacement.
        fs::create_dir(&path).unwrap();
        assert!(other.begin(&Uuid::new_v4().to_string()).await.is_err());
        assert_eq!(fs::read_dir(&path).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn replay_preserves_ciphertext_and_file_identity() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let store = Store::init(root).await.unwrap();
        assert_eq!(fs::read_dir(root).unwrap().count(), 0);
        for key in [None, Some(yo_crypto::random())] {
            let id = Uuid::new_v4();
            let name = id.simple().to_string();
            let old = root.join(&name);
            let new = root.join(&name[..3]).join(&name);
            let id = id.to_string();
            let mut w = store.write(&id, key.clone()).await.unwrap();
            w.push(b"private media").await.unwrap();
            let n = w.finish().await.unwrap();
            fs::rename(&new, &old).unwrap();
            // A legacy library has no prefix directories yet.
            fs::remove_dir(new.parent().unwrap()).unwrap();
            let before = fs::read(&old).unwrap();
            let meta = fs::metadata(&old).unwrap();
            store.check_size(&id, key.is_some(), n).await.unwrap();
            if let Some(k) = &key {
                store.encrypted_footer(&id, k, n).await.unwrap();
            }
            let mut reader = store.read(&id, key.clone(), n).await.unwrap();
            assert!(store.write(&id, None).await.is_err());
            assert!(
                store
                    .migration()
                    .relocate(&id, meta.len() + 1)
                    .await
                    .is_err()
            );
            let mut batch = store.migration();
            assert!(!new.parent().unwrap().exists());
            assert!(batch.relocate(&id, meta.len()).await.unwrap());
            batch.sync().await.unwrap();
            assert!(!store.migration().relocate(&id, meta.len()).await.unwrap());
            assert_eq!(reader.part(0, n - 1).await.unwrap(), b"private media");
            assert_eq!(fs::read(&new).unwrap(), before);
            #[cfg(unix)]
            {
                let after = fs::metadata(&new).unwrap();
                assert_eq!((meta.dev(), meta.ino()), (after.dev(), after.ino()));
            }
            drop(reader);
            assert!(!old.exists());
            store.read(&id, key, n).await.unwrap();
            store.delete(&id).await.unwrap();
            store.delete(&id).await.unwrap();
            assert!(!new.exists());
        }
    }

    #[tokio::test]
    async fn never_overwrite_follow_links_or_silently_drop_conflicts() {
        let tmp = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let store = Store::init(root).await.unwrap();
        let id = Uuid::new_v4();
        let name = id.simple().to_string();
        let old = root.join(&name);
        let prefix = root.join(&name[..3]);
        let new = prefix.join(&name);
        let id = id.to_string();
        assert!(store.write("../x", None).await.is_err());
        assert!(store.migration().relocate(&id, 3).await.is_err());
        fs::write(&old, b"old").unwrap();
        #[cfg(unix)]
        symlink(outside.path(), &prefix).unwrap();
        #[cfg(windows)]
        fs::create_dir(root.join("outside")).unwrap();
        #[cfg(windows)]
        assert!(
            std::process::Command::new("cmd.exe")
                .args(["/d", "/c", "mklink", "/J", "bucket"])
                .arg(root.join("outside"))
                .current_dir(root)
                .status()
                .unwrap()
                .success()
        );
        #[cfg(windows)]
        fs::rename(root.join("bucket"), &prefix).unwrap();
        assert!(store.open_raw(&id).await.is_err());
        assert!(store.delete(&id).await.is_err());
        assert!(store.migration().relocate(&id, 3).await.is_err());
        assert!(!new.exists());
        #[cfg(windows)]
        fs::remove_dir(&prefix).unwrap();
        #[cfg(unix)]
        fs::remove_file(&prefix).unwrap();
        fs::create_dir(&prefix).unwrap();
        #[cfg(unix)]
        {
            symlink(&old, &new).unwrap();
            assert!(store.open_raw(&id).await.is_err());
            assert!(store.check_size(&id, false, 3).await.is_err());
            fs::remove_file(&new).unwrap();
        }
        fs::write(&new, b"new").unwrap();
        assert!(store.open_raw(&id).await.is_err());
        assert!(store.migration().relocate(&id, 3).await.is_err());
        assert!(store.delete(&id).await.is_err());
        let dest = Store::existing(outside.path()).await.unwrap();
        assert!(store.snapshot(&dest, &id, 3).await.is_err());
        assert_eq!(fs::read(&new).unwrap(), b"new");
        assert_eq!(fs::read(&old).unwrap(), b"old");
        fs::remove_file(&new).unwrap();
        store.snapshot(&dest, &id, 3).await.unwrap();
        store.delete(&id).await.unwrap();
        assert_eq!(dest.disk_size(&id).await.unwrap(), 3);
        assert!(!old.exists());
    }

    #[tokio::test]
    async fn snapshot_reuses_only_a_pinned_bucket_and_honours_cancellation() {
        let tmp = tempfile::tempdir().unwrap();
        let source = Store::init(&tmp.path().join("live")).await.unwrap();
        let path = tmp.path().join("snapshot");
        let dest = Store::init(&path).await.unwrap();
        let ids = [
            Uuid::from_u128(1),
            Uuid::from_u128(2),
            Uuid::from_u128(u128::MAX),
        ];
        for id in ids {
            fs::write(
                tmp.path().join("live").join(id.simple().to_string()),
                b"abc",
            )
            .unwrap();
        }
        let batch = ids.map(|id| (id, 3)).to_vec();
        assert!(
            source
                .snapshot_batch(&dest, batch.clone(), || true)
                .await
                .is_err()
        );
        assert_eq!(fs::read_dir(&path).unwrap().count(), 0);
        source.snapshot_batch(&dest, batch, || false).await.unwrap();
        let mut reader = SnapshotReader::open(&path).unwrap();
        for id in ids {
            assert_eq!(reader.file(id).unwrap().metadata().unwrap().len(), 3);
        }
        let id = ids[2];
        let name = id.simple().to_string();
        fs::write(path.join(&name), b"abc").unwrap();
        assert!(reader.file(id).is_err());
        #[cfg(unix)]
        {
            fs::remove_file(path.join(&name)).unwrap();
            let object = path.join("fff").join(&name);
            fs::remove_file(&object).unwrap();
            symlink(tmp.path().join("live").join(&name), object).unwrap();
            assert!(reader.file(id).is_err());
        }
    }

    #[test]
    fn missing_old_path_after_concurrent_move_retries_new_path() {
        let tmp = tempfile::tempdir().unwrap();
        let root = open_root(tmp.path()).unwrap();
        let name = Uuid::new_v4().simple().to_string();
        let dir = directory(&root, &name, true).unwrap();
        fs::write(tmp.path().join(&name), b"old").unwrap();
        let calls = std::cell::Cell::new(0);
        let len = lookup(&root, &name, |fd, n| {
            let result = size(fd, n);
            if calls.replace(calls.get() + 1) == 0 {
                relocate(&root, n, &dir).unwrap();
            }
            result
        })
        .unwrap();
        assert_eq!((len, calls.get()), (3, 3));
    }

    #[test]
    fn permission_denial_never_falls_back_to_a_legacy_object() {
        let tmp = tempfile::tempdir().unwrap();
        let root = open_root(tmp.path()).unwrap();
        let name = Uuid::new_v4().simple().to_string();
        let _dir = directory(&root, &name, true).unwrap();
        fs::write(tmp.path().join(&name), b"old").unwrap();
        let result = lookup(&root, &name, |dir, n| {
            if std::ptr::eq(dir, &root) {
                size(dir, n)
            } else {
                Err(io::ErrorKind::PermissionDenied.into())
            }
        });
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::PermissionDenied);
    }

    #[tokio::test]
    async fn failed_sync_is_retried_even_after_unlink() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::init(tmp.path()).await.unwrap();
        let id = Uuid::from_u128(1);
        let mut writer = store.write(&id.to_string(), None).await.unwrap();
        writer.push(b"pending").await.unwrap();
        writer.finish().await.unwrap();
        for _ in 0..2 {
            assert!(
                store
                    .delete_batch_with(vec![id], |_| Err(io::Error::other("sync")))
                    .await
                    .is_err()
            );
            assert!(
                !tmp.path()
                    .join("000")
                    .join(id.simple().to_string())
                    .exists()
            );
        }
        assert!(store.delete_batch(vec![id]).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn delete_batch_removes_objects_and_reports_conflicts() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let store = Store::init(root).await.unwrap();
        let ok = Uuid::from_u128(1);
        let flat = Uuid::from_u128(2);
        let missing = Uuid::from_u128(3);
        let clash = Uuid::from_u128(u128::MAX);
        let mut writer = store.write(&ok.to_string(), None).await.unwrap();
        writer.push(b"ok").await.unwrap();
        writer.finish().await.unwrap();
        let mut writer = store.write(&clash.to_string(), None).await.unwrap();
        writer.push(b"clash").await.unwrap();
        writer.finish().await.unwrap();
        fs::write(root.join(flat.simple().to_string()), b"flat").unwrap();
        let legacy = root.join(clash.simple().to_string());
        fs::write(&legacy, b"legacy").unwrap();

        let conflicts = store
            .delete_batch(vec![ok, flat, missing, clash])
            .await
            .unwrap();
        assert_eq!(conflicts, vec![clash]);
        assert!(!root.join("000").join(ok.simple().to_string()).exists());
        assert!(!root.join(flat.simple().to_string()).exists());
        assert!(root.join("fff").join(clash.simple().to_string()).exists());
        assert_eq!(fs::read(&legacy).unwrap(), b"legacy");
        assert_eq!(
            store.delete_batch(vec![ok, clash]).await.unwrap(),
            vec![clash]
        );
    }

    #[tokio::test]
    async fn retired_batch_replays_and_leaves_foreign_entries_untouched() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let store = Store::init(root).await.unwrap();
        let a = Uuid::from_u128(1);
        let b = Uuid::from_u128(2);
        let c = Uuid::from_u128(u128::MAX);
        let flat = root.join(a.simple().to_string());
        let nested = root.join("000").join(b.simple().to_string());
        fs::create_dir(root.join("000")).unwrap();
        fs::create_dir(root.join("fff")).unwrap();
        fs::write(&flat, b"a").unwrap();
        fs::write(&nested, b"b").unwrap();
        fs::write(root.join("fff").join(c.simple().to_string()), b"c").unwrap();
        let sentinel = root.join("000/foreign");
        fs::write(&sentinel, b"keep").unwrap();
        for _ in 0..2 {
            store.retire_batch(vec![a, b, c]).await.unwrap();
            assert!(!flat.exists() && !nested.exists() && !root.join("fff").exists());
            assert_eq!(fs::read(&sentinel).unwrap(), b"keep");
        }
    }

    #[tokio::test]
    async fn abandoned_creation_is_cleaned_before_writer_handoff() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::init(tmp.path()).await.unwrap();
        let id = Uuid::new_v4().to_string();
        drop(store.begin(&id).await.unwrap());
        let (mut file, dir) = store.restore_file(&id).await.unwrap();
        use tokio::io::AsyncWriteExt;
        file.write_all(b"data").await.unwrap();
        file.flush().await.unwrap();
        drop((file, dir));
        assert_eq!(store.disk_size(&id).await.unwrap(), 4);
    }

    #[tokio::test]
    async fn concurrent_first_writers_share_one_directory() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::init(tmp.path()).await.unwrap();
        let a = "abc00000-0000-4000-8000-000000000001";
        let b = "abc00000-0000-4000-8000-000000000002";
        let (x, y) = tokio::join!(store.write(a, None), store.write(b, None));
        let (x, y) = (x.unwrap(), y.unwrap());
        assert!(store.write(a, None).await.is_err());
        assert_eq!(fs::read_dir(tmp.path().join("abc")).unwrap().count(), 2);
        drop((x, y));
        assert_eq!(fs::read_dir(tmp.path().join("abc")).unwrap().count(), 0);
    }
}
