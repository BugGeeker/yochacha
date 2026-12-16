//! Keep the library and prefix directories pinned during every operation.
//! The on-disk name is independent of the original ID used for authentication.
use crate::{Error, Result, Store};
use rustix::fs::{
    AtFlags, FileType, Mode, OFlags, RenameFlags, fsync, linkat, mkdirat, open, openat,
    renameat_with, statat, unlinkat,
};
use rustix::io::Errno;
use std::{fs::File, io, path::Path, sync::Arc};
use uuid::Uuid;

const READ: OFlags = OFlags::RDONLY
    .union(OFlags::CLOEXEC)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::NONBLOCK);
const PREFIX: usize = 3;
pub const PREFIX_DIRS: u64 = 1 << (4 * PREFIX);

fn optional<T>(r: io::Result<T>) -> io::Result<Option<T>> {
    match r {
        Ok(value) => Ok(Some(value)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn directory(root: &File, name: &str, create: bool) -> io::Result<File> {
    let prefix = &name[..PREFIX];
    let get = || openat(root, prefix, READ | OFlags::DIRECTORY, Mode::empty());
    let fd = match get() {
        Err(Errno::NOENT) if create => {
            match mkdirat(root, prefix, Mode::RWXU) {
                Ok(()) | Err(Errno::EXIST) => (),
                Err(e) => return Err(e.into()),
            }
            fsync(root)?;
            get()?
        }
        other => other?,
    };
    Ok(fd.into())
}

fn size(dir: &File, name: &str) -> io::Result<u64> {
    let st = statat(dir, name, AtFlags::SYMLINK_NOFOLLOW)?;
    if FileType::from_raw_mode(st.st_mode) != FileType::RegularFile || st.st_size < 0 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(st.st_size as u64)
}

fn read(dir: &File, name: &str) -> io::Result<File> {
    let file = File::from(openat(dir, name, READ, Mode::empty())?);
    if !file.metadata()?.is_file() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(file)
}

fn create(dir: &File, name: &str) -> io::Result<File> {
    Ok(openat(
        dir,
        name,
        OFlags::WRONLY | OFlags::CLOEXEC | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW,
        Mode::RUSR | Mode::WUSR,
    )?
    .into())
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
            let _ = unlinkat(&self.dir, name, AtFlags::empty());
        }
    }
}

impl Store {
    pub async fn existing(path: &Path) -> Result<Self> {
        let path = path.to_owned();
        let fd = tokio::task::spawn_blocking(move || {
            open(path, READ | OFlags::DIRECTORY, Mode::empty())
        })
        .await
        .map_err(io::Error::other)?
        .map_err(io::Error::from)?;
        Ok(Self(Arc::new(fd.into())))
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
        let root = self.0.clone();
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
                unlinkat(parent, name, AtFlags::empty())?;
                fsync(parent)?;
            }
            Ok(())
        })
        .await
    }

    // Only for the retired base library. Its database is retained until all
    // batches are durable, so interrupted batches can safely be replayed.
    pub async fn retire_batch(&self, ids: Vec<Uuid>) -> Result<()> {
        let root = self.0.clone();
        tokio::task::spawn_blocking(move || -> io::Result<()> {
            let mut dirs = std::collections::BTreeMap::new();
            for id in ids {
                let name = id.simple().to_string();
                if let Some((dir, _)) = unique(&root, &name)? {
                    unlinkat(
                        dir.as_ref().unwrap_or(&root),
                        name.as_str(),
                        AtFlags::empty(),
                    )?;
                    if let Some(dir) = dir {
                        dirs.insert(name[..PREFIX].to_owned(), dir);
                    }
                }
            }
            for (prefix, dir) in dirs {
                fsync(&dir)?;
                // Never recurse into a shared bucket or remove foreign entries.
                match unlinkat(&root, prefix.as_str(), AtFlags::REMOVEDIR) {
                    Ok(()) | Err(Errno::NOTEMPTY | Errno::EXIST | Errno::NOENT) => (),
                    Err(e) => return Err(e.into()),
                }
            }
            fsync(&root)?;
            Ok(())
        })
        .await
        .map_err(io::Error::other)??;
        Ok(())
    }

    pub async fn snapshot(&self, dest: &Store, id: &str, expected: u64) -> Result<()> {
        let dest = dest.0.clone();
        self.run(id, move |root, name| {
            let (dir, len) = unique(root, name)?.ok_or(io::ErrorKind::NotFound)?;
            if len != expected {
                return Err(io::ErrorKind::InvalidData.into());
            }
            let src = dir.as_ref().unwrap_or(root);
            let dst = directory(&dest, name, true)?;
            if linkat(src, name, &dst, name, AtFlags::empty()).is_err() {
                let mut input = read(src, name)?;
                let mut out = create(&dst, name)?;
                if io::copy(&mut input, &mut out)? != expected {
                    return Err(io::ErrorKind::InvalidData.into());
                }
            }
            Ok(())
        })
        .await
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
                    renameat_with(root, name, &dir, name, RenameFlags::NOREPLACE)?;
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
        let root = self.store.0.clone();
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
    use std::{
        fs,
        os::unix::fs::{MetadataExt, symlink},
    };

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
            let after = fs::metadata(&new).unwrap();
            assert_eq!((meta.dev(), meta.ino()), (after.dev(), after.ino()));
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
        symlink(outside.path(), &prefix).unwrap();
        assert!(store.open_raw(&id).await.is_err());
        assert!(store.delete(&id).await.is_err());
        assert!(store.migration().relocate(&id, 3).await.is_err());
        assert!(!new.exists());
        fs::remove_file(&prefix).unwrap();
        fs::create_dir(&prefix).unwrap();
        symlink(&old, &new).unwrap();
        assert!(store.open_raw(&id).await.is_err());
        assert!(store.check_size(&id, false, 3).await.is_err());
        fs::remove_file(&new).unwrap();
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

    #[test]
    fn missing_old_path_after_concurrent_move_retries_new_path() {
        let tmp = tempfile::tempdir().unwrap();
        let root = File::open(tmp.path()).unwrap();
        let name = Uuid::new_v4().simple().to_string();
        let dir = directory(&root, &name, true).unwrap();
        fs::write(tmp.path().join(&name), b"old").unwrap();
        let calls = std::cell::Cell::new(0);
        let len = lookup(&root, &name, |fd, n| {
            let result = size(fd, n);
            if calls.replace(calls.get() + 1) == 0 {
                renameat_with(&root, n, &dir, n, RenameFlags::NOREPLACE).unwrap();
            }
            result
        })
        .unwrap();
        assert_eq!((len, calls.get()), (3, 3));
    }

    #[test]
    fn permission_denial_never_falls_back_to_a_legacy_object() {
        let tmp = tempfile::tempdir().unwrap();
        let root = File::open(tmp.path()).unwrap();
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
