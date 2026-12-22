use super::{File, PREFIX, Path, io};
use rustix::fs::{
    AtFlags, FileType, Mode, OFlags, RenameFlags, linkat, mkdirat, open, openat, renameat_with,
    statat, unlinkat,
};
use rustix::io::Errno;
const READ: OFlags = OFlags::RDONLY
    .union(OFlags::CLOEXEC)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::NONBLOCK);
pub(super) fn directory(root: &File, name: &str, create: bool) -> io::Result<File> {
    open_directory(root, name, create, true)
}

// Temporary links are disposable on restart. Only durable object creation
// and migration need to sync the parent when a prefix first appears.
pub(super) fn snapshot_directory(root: &File, name: &str) -> io::Result<File> {
    open_directory(root, name, true, false)
}

fn open_directory(root: &File, name: &str, create: bool, durable: bool) -> io::Result<File> {
    let prefix = &name[..PREFIX];
    let get = || openat(root, prefix, READ | OFlags::DIRECTORY, Mode::empty());
    let fd = match get() {
        Err(Errno::NOENT) if create => {
            match mkdirat(root, prefix, Mode::RWXU) {
                Ok(()) | Err(Errno::EXIST) => (),
                Err(e) => return Err(e.into()),
            }
            if durable {
                fsync(root)?;
            }
            get()?
        }
        other => other?,
    };
    Ok(fd.into())
}

pub(super) fn size(dir: &File, name: &str) -> io::Result<u64> {
    let st = statat(dir, name, AtFlags::SYMLINK_NOFOLLOW)?;
    if FileType::from_raw_mode(st.st_mode) != FileType::RegularFile || st.st_size < 0 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(st.st_size as u64)
}

pub(super) fn read(dir: &File, name: &str) -> io::Result<File> {
    let file = File::from(openat(dir, name, READ, Mode::empty())?);
    if !file.metadata()?.is_file() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(file)
}

pub(super) fn create(dir: &File, name: &str) -> io::Result<File> {
    Ok(openat(
        dir,
        name,
        OFlags::WRONLY | OFlags::CLOEXEC | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW,
        Mode::RUSR | Mode::WUSR,
    )?
    .into())
}

pub(super) fn open_root(path: &Path) -> io::Result<File> {
    Ok(open(path, READ | OFlags::DIRECTORY, Mode::empty())?.into())
}
pub(super) fn unlink(dir: &File, name: &str) -> io::Result<()> {
    Ok(unlinkat(dir, name, AtFlags::empty())?)
}
pub(super) fn remove_bucket(dir: &File, name: &str) -> io::Result<()> {
    match unlinkat(dir, name, AtFlags::REMOVEDIR) {
        Ok(()) | Err(Errno::NOTEMPTY | Errno::EXIST | Errno::NOENT) => Ok(()),
        Err(e) => Err(e.into()),
    }
}
pub(super) fn link(src: &File, name: &str, dst: &File) -> io::Result<()> {
    Ok(linkat(src, name, dst, name, AtFlags::empty())?)
}
pub(super) fn relocate(src: &File, name: &str, dst: &File) -> io::Result<()> {
    Ok(renameat_with(src, name, dst, name, RenameFlags::NOREPLACE)?)
}
pub(super) fn fsync(dir: &File) -> io::Result<()> {
    Ok(rustix::fs::fsync(dir)?)
}
// One filesystem commit for the whole batch avoids a costly per-directory
// fsync when deleted objects are spread across prefix buckets.
#[cfg(any(target_os = "linux", target_os = "android"))]
pub(super) fn syncfs(dir: &File) -> io::Result<()> {
    Ok(rustix::fs::syncfs(dir)?)
}
