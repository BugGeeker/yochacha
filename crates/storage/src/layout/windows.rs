// Directory handles deny delete sharing, so the directory cannot be swapped
// between resolving its final path and opening an object. Names are UUID hex.
use super::{File, PREFIX, Path, io};
use std::{
    ffi::OsString,
    fs,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::PathBuf,
};
use windows_sys::Win32::Storage::FileSystem::*;

fn checked(file: File, dir: bool) -> io::Result<File> {
    let m = file.metadata()?;
    if m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (if dir { !m.is_dir() } else { !m.is_file() })
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(file)
}
pub(super) fn open_root(path: &Path) -> io::Result<File> {
    checked(
        File::options()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?,
        true,
    )
}
fn child(parent: &File, name: &str) -> io::Result<PathBuf> {
    let mut buf = vec![0u16; 512];
    loop {
        // SAFETY: live handle and writable buffer of the reported size.
        let n = unsafe {
            GetFinalPathNameByHandleW(
                parent.as_raw_handle(),
                buf.as_mut_ptr(),
                buf.len() as u32,
                0,
            )
        } as usize;
        if n == 0 {
            return Err(io::Error::last_os_error());
        }
        if n < buf.len() {
            return Ok(PathBuf::from(OsString::from_wide(&buf[..n])).join(name));
        }
        buf.resize(n + 1, 0);
    }
}
pub(super) fn directory(parent: &File, name: &str, create: bool) -> io::Result<File> {
    let path = child(parent, &name[..PREFIX])?;
    if create
        && let Err(e) = fs::create_dir(&path)
        && e.kind() != io::ErrorKind::AlreadyExists
    {
        return Err(e);
    }
    open_root(&path)
}
pub(super) fn snapshot_directory(root: &File, name: &str) -> io::Result<File> {
    directory(root, name, true)
}
pub(super) fn read(dir: &File, name: &str) -> io::Result<File> {
    checked(
        File::options()
            .read(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(child(dir, name)?)?,
        false,
    )
}
pub(super) fn size(dir: &File, name: &str) -> io::Result<u64> {
    Ok(read(dir, name)?.metadata()?.len())
}
pub(super) fn create(dir: &File, name: &str) -> io::Result<File> {
    File::options()
        .write(true)
        .create_new(true)
        .custom_flags(FILE_FLAG_WRITE_THROUGH)
        .open(child(dir, name)?)
}
pub(super) fn unlink(dir: &File, name: &str) -> io::Result<()> {
    fs::remove_file(child(dir, name)?)
}
pub(super) fn remove_bucket(dir: &File, name: &str) -> io::Result<()> {
    match fs::remove_dir(child(dir, name)?) {
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::DirectoryNotEmpty | io::ErrorKind::NotFound
            ) =>
        {
            Ok(())
        }
        r => r,
    }
}
pub(super) fn link(src: &File, name: &str, dst: &File) -> io::Result<()> {
    fs::hard_link(child(src, name)?, child(dst, name)?)
}
pub(super) fn relocate(src: &File, name: &str, dst: &File) -> io::Result<()> {
    let wide = |p: PathBuf| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    let (from, to) = (wide(child(src, name)?), wide(child(dst, name)?));
    // No REPLACE_EXISTING. Flush the move before committing a checkpoint.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
// Windows does not support fsync of a directory with ordinary user access.
// Data files are flushed before publication and moves use write-through.
pub(super) fn fsync(_: &File) -> io::Result<()> {
    Ok(())
}
