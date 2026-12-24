//! The fnOS launcher owns the PID and redirects both descriptors to service.log.
//! Reopen them on rotation so startup errors and child diagnostics follow the log.
use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
const LIMIT: u64 = 10 * 1024 * 1024;

pub(super) struct Writer {
    path: PathBuf,
    retry: Instant,
}

impl Writer {
    pub(super) fn new(path: PathBuf) -> Self {
        Self {
            path,
            retry: Instant::now(),
        }
    }
}

fn rotate(path: &Path) -> io::Result<File> {
    let old = path.with_extension("log.old");
    let oldest = path.with_extension("log.old.1");
    for p in [path, &old, &oldest] {
        match p.symlink_metadata() {
            Ok(meta) if !meta.is_file() => return Err(io::Error::other("unexpected log type")),
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
    }
    // Allocate before changing any name. If allocation fails the existing
    // descriptor is still usable and has its original directory entry.
    let next = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new(".")))?;
    // The launcher may append startup status lines through a separate fd.
    let flags = rustix::fs::fcntl_getfl(next.as_file())?;
    rustix::fs::fcntl_setfl(next.as_file(), flags | rustix::fs::OFlags::APPEND)?;
    if old.try_exists()? {
        fs::rename(&old, oldest)?;
    }
    fs::rename(path, &old)?;
    let file = next.persist(path).map_err(|e| {
        let _ = fs::rename(&old, path);
        e.error
    })?;
    Ok(file)
}

impl Write for Writer {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let mut out = io::stdout().lock();
        if Instant::now() >= self.retry
            && self
                .path
                .symlink_metadata()
                .is_ok_and(|m| m.len() > 0 && m.len().saturating_add(buf.len() as u64) > LIMIT)
        {
            out.flush()?;
            let _err = io::stderr().lock();
            let result = rotate(&self.path).and_then(|file| {
                rustix::stdio::dup2_stdout(&file)?;
                rustix::stdio::dup2_stderr(&file)?;
                Ok(())
            });
            if result.is_err() {
                self.retry = Instant::now() + Duration::from_secs(60);
                let _ = writeln!(out, "日志轮转暂缓，请检查日志目录和可用空间");
            }
        }
        out.write(buf)
    }
    fn flush(&mut self) -> io::Result<()> {
        io::stdout().flush()
    }
}

#[test]
fn keeps_three_files_and_rejects_links() -> io::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("service.log");
    fs::write(&path, "0")?;
    for n in 1..=5 {
        write!(rotate(&path)?, "{n}")?;
    }
    assert_eq!(fs::read_dir(dir.path())?.count(), 3);
    for (name, want) in [
        ("service.log", "5"),
        ("service.log.old", "4"),
        ("service.log.old.1", "3"),
    ] {
        assert_eq!(fs::read_to_string(dir.path().join(name))?, want);
    }
    fs::remove_file(path.with_extension("log.old"))?;
    std::os::unix::fs::symlink(&path, path.with_extension("log.old"))?;
    assert!(rotate(&path).is_err());
    assert_eq!(fs::read_to_string(path)?, "5");
    Ok(())
}
