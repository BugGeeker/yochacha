//! Seekable output is limited to empty, unencrypted staging objects.
//! The normal Pending guard and publication checks still own the file.
use super::{BLOCK, Error, Result, Writer};
use sha2::{Digest, Sha256};
use std::os::fd::AsRawFd;
use tokio::io::AsyncReadExt;

impl Writer {
    fn require_empty_plain(&self) -> Result<()> {
        if self.key.is_some() || self.len != 0 || !self.buf.is_empty() {
            return Err(Error::Invalid);
        }
        Ok(())
    }

    pub fn plain_output(&mut self) -> Result<Option<std::fs::File>> {
        if self.key.is_some() || !std::path::Path::new("/proc/self/fd").is_dir() {
            return Ok(None);
        }
        self.require_empty_plain()?;
        self.check_output_space()?;
        let fd = self.file.as_raw_fd();
        if self.seekable {
            return Err(Error::Invalid);
        }
        let file = match std::fs::OpenOptions::new()
            .write(true)
            .open(format!("/proc/self/fd/{fd}"))
        {
            Ok(file) => file,
            // Some sandboxes expose procfs but forbid reopening descriptors.
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
                ) =>
            {
                return Ok(None);
            }
            Err(e) => return Err(e.into()),
        };
        if file.metadata()?.len() != 0 {
            return Err(Error::Invalid);
        }
        self.seekable = true;
        Ok(Some(file))
    }

    pub fn check_output_space(&self) -> Result<()> {
        self.check_space(BLOCK)
    }

    /// Only call after the muxer exits. Hash from offset zero, never from
    /// its last seek position. A short or growing file fails publication.
    pub async fn hash_output(&mut self) -> Result<()> {
        self.require_empty_plain()?;
        self.check_output_space()?;
        let fd = self.file.as_raw_fd();
        if !self.seekable {
            return Err(Error::Invalid);
        }
        // Resolve the fd while it is still borrowed, before any cancellation point.
        let file = std::fs::File::open(format!("/proc/self/fd/{fd}"))?;
        let length = file.metadata()?.len();
        if length == 0 {
            return Err(Error::Invalid);
        }
        let mut input = tokio::fs::File::from_std(file);
        let mut hash = Sha256::new();
        let mut remaining = length;
        let mut buf = vec![0; BLOCK];
        while remaining > 0 {
            let n = remaining.min(BLOCK as u64) as usize;
            input.read_exact(&mut buf[..n]).await?;
            hash.update(&buf[..n]);
            remaining -= n as u64;
        }
        if input.metadata().await?.len() != length {
            return Err(Error::Invalid);
        }
        // A cancelled or failed read must never leave a publishable prefix.
        self.hash = hash;
        self.len = length;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Store;

    use std::io::{Seek, SeekFrom, Write};
    use uuid::Uuid;

    #[tokio::test]
    async fn hashes_final_bytes_after_muxer_seeks() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::init(tmp.path()).await.unwrap();
        let id = Uuid::new_v4().to_string();
        let mut writer = store.write(&id, None).await.unwrap();
        let mut file = writer.plain_output().unwrap().unwrap();
        assert!(writer.plain_output().is_err());
        assert!(writer.push(b"mixed").await.is_err());
        assert!(writer.hash_output().await.is_err());
        assert_eq!(writer.len, 0);
        let mut bytes = vec![0; BLOCK + 13];
        file.write_all(&bytes).unwrap();
        file.seek(SeekFrom::Start(4)).unwrap();
        file.write_all(b"moov").unwrap();
        drop(file);
        bytes[4..8].copy_from_slice(b"moov");
        writer.hash_output().await.unwrap();
        assert_eq!(writer.checksum(), Sha256::digest(&bytes).to_vec());
        assert!(writer.plain_output().is_err());
        assert!(writer.push(b"overwrite").await.is_err());
        assert_eq!(writer.finish().await.unwrap(), bytes.len() as u64);
    }

    #[tokio::test]
    async fn rejects_encrypted_empty_and_low_space_outputs() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::init(tmp.path()).await.unwrap();
        let id = Uuid::new_v4().to_string();
        let mut encrypted = store.write(&id, Some(yo_crypto::random())).await.unwrap();
        assert!(encrypted.plain_output().unwrap().is_none());
        assert!(encrypted.hash_output().await.is_err());
        drop(encrypted);
        let mut writer = store.write(&id, None).await.unwrap();
        assert!(writer.hash_output().await.is_err());
        assert!(writer.reserve_space(u64::MAX).plain_output().is_err());
    }
}
