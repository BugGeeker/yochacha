//! 不可变文件。每个完整块独立认证，末尾是认证后的格式、块长和明文总长度。
use sha2::{Digest, Sha256};
use std::{
    io::{self, SeekFrom},
    path::{Path, PathBuf},
};
use tokio::{
    fs::{self, File},
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
};
use uuid::Uuid;
use yo_crypto::{Key, OVERHEAD, open, seal};
pub const BLOCK: usize = 1 << 20;
const FOOTER: usize = 16 + OVERHEAD;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("文件读写失败")]
    Io(#[from] io::Error),
    #[error("文件完整性检查失败")]
    Invalid,
}
impl From<yo_crypto::Invalid> for Error {
    fn from(_: yo_crypto::Invalid) -> Self {
        Self::Invalid
    }
}
pub type Result<T> = std::result::Result<T, Error>;
#[derive(Clone)]
pub struct Store(PathBuf);
impl Store {
    pub async fn init(path: &Path) -> Result<Self> {
        fs::create_dir_all(path).await?;
        Ok(Self(path.to_owned()))
    }
    fn path(&self, id: &str) -> Result<PathBuf> {
        let id = Uuid::parse_str(id).map_err(|_| Error::Invalid)?;
        Ok(self.0.join(id.simple().to_string()))
    }
    pub async fn write(&self, id: &str, key: Option<Key>) -> Result<Writer> {
        let path = self.path(id)?;
        let file = File::options()
            .write(true)
            .create_new(true)
            .open(&path)
            .await?;
        Ok(Writer {
            file,
            path: Some(path),
            id: id.to_owned(),
            key,
            hash: Sha256::new(),
            buf: Vec::with_capacity(BLOCK),
            len: 0,
        })
    }
    // Preflight a batch without opening all its files or reading any payload.
    pub async fn check_size(&self, id: &str, encrypted: bool, length: u64) -> Result<()> {
        let meta = fs::metadata(self.path(id)?).await?;
        let overhead = if encrypted { Self::overhead(length) } else { 0 };
        if !meta.is_file() || length == 0 || meta.len().checked_sub(length) != Some(overhead) {
            return Err(Error::Invalid);
        }
        Ok(())
    }
    fn overhead(length: u64) -> u64 {
        length.div_ceil(BLOCK as u64) * OVERHEAD as u64 + FOOTER as u64
    }
    pub async fn read(&self, id: &str, key: Option<Key>, length: u64) -> Result<Reader> {
        let mut file = File::open(self.path(id)?).await?;
        let disk = file.metadata().await?.len();
        if length == 0 || disk < length {
            return Err(Error::Invalid);
        }
        if let Some(k) = key.as_ref() {
            Self::verify_footer(&mut file, id, k, length, disk).await?;
        } else if disk != length {
            return Err(Error::Invalid);
        }
        Ok(Reader {
            file,
            id: id.to_owned(),
            key,
            length,
        })
    }
    async fn verify_footer(
        file: &mut File,
        id: &str,
        k: &Key,
        length: u64,
        disk: u64,
    ) -> Result<[u8; FOOTER]> {
        if length == 0 || disk.checked_sub(length) != Some(Self::overhead(length)) {
            return Err(Error::Invalid);
        }
        file.seek(SeekFrom::End(-(FOOTER as i64))).await?;
        let mut tag = [0u8; FOOTER];
        file.read_exact(&mut tag).await?;
        if *open(k, &format!("v1/{id}/manifest"), &tag)? != manifest(length) {
            return Err(Error::Invalid);
        }

        Ok(tag)
    }
    /// 和直连读取共用验证路径，只返回通过认证的原始密文清单。
    pub async fn encrypted_footer(&self, id: &str, key: &Key, length: u64) -> Result<Vec<u8>> {
        let mut file = File::open(self.path(id)?).await?;
        let disk = file.metadata().await?.len();
        Ok(Self::verify_footer(&mut file, id, key, length, disk)
            .await?
            .to_vec())
    }
    pub async fn delete(&self, id: &str) -> Result<()> {
        match fs::remove_file(self.path(id)?).await {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
}
fn manifest(len: u64) -> Vec<u8> {
    [(BLOCK as u64).to_le_bytes(), len.to_le_bytes()].concat()
}
pub struct Writer {
    file: File,
    path: Option<PathBuf>,
    key: Option<Key>,
    id: String,
    hash: Sha256,
    buf: Vec<u8>,
    pub len: u64,
}
impl Drop for Writer {
    fn drop(&mut self) {
        if let Some(p) = self.path.take() {
            let _ = std::fs::remove_file(p);
        }
    }
}
impl Writer {
    pub async fn push(&mut self, mut data: &[u8]) -> Result<()> {
        self.hash.update(data);
        while !data.is_empty() {
            let n = (BLOCK - self.buf.len()).min(data.len());
            self.buf.extend_from_slice(&data[..n]);
            data = &data[n..];
            if self.buf.len() == BLOCK {
                self.chunk().await?
            }
        }
        Ok(())
    }
    async fn chunk(&mut self) -> Result<()> {
        if self.buf.is_empty() {
            return Ok(());
        }
        if let Some(k) = self.key.as_ref() {
            let encrypted = seal(
                k,
                &format!("v1/{}/{}", self.id, self.len / BLOCK as u64),
                &self.buf,
            )?;
            self.file.write_all(&encrypted).await?
        } else {
            self.file.write_all(&self.buf).await?
        }
        self.len += self.buf.len() as u64;
        self.buf.clear();
        Ok(())
    }
    pub fn checksum(&self) -> Vec<u8> {
        self.hash.clone().finalize().to_vec()
    }
    pub async fn finish(mut self) -> Result<u64> {
        self.chunk().await?;
        if self.len == 0 {
            return Err(Error::Invalid);
        }
        if let Some(k) = self.key.as_ref() {
            let tag = seal(k, &format!("v1/{}/manifest", self.id), &manifest(self.len))?;
            self.file.write_all(&tag).await?;
        }
        self.file.flush().await?;
        self.file.sync_all().await?;
        if let Some(dir) = self.path.as_deref().and_then(Path::parent) {
            File::open(dir).await?.sync_all().await?
        }
        self.path = None;
        Ok(self.len)
    }
}
pub struct Reader {
    file: File,
    key: Option<Key>,
    id: String,
    pub length: u64,
}
impl Reader {
    /// 返回覆盖 start 的单块切片，调用方每次读取前重新核对授权。
    pub async fn part(&mut self, start: u64, end: u64) -> Result<Vec<u8>> {
        if start > end || end >= self.length {
            return Err(Error::Invalid);
        }
        let idx = start / (BLOCK as u64);
        let base = idx * BLOCK as u64;
        let size = (self.length - base).min(BLOCK as u64) as usize;
        let a = (start - base) as usize;
        let b = (end - base + 1).min(size as u64) as usize;
        if let Some(k) = self.key.as_ref() {
            // 即使只返回一个字节，也必须先认证整个密文块。
            self.file
                .seek(SeekFrom::Start(idx * (BLOCK + OVERHEAD) as u64))
                .await?;
            let mut raw = vec![0; size + OVERHEAD];
            self.file.read_exact(&mut raw).await?;
            Ok(open(k, &format!("v1/{}/{}", self.id, idx), &raw)?[a..b].to_vec())
        } else {
            self.file.seek(SeekFrom::Start(start)).await?;
            let mut data = vec![0; b - a];
            self.file.read_exact(&mut data).await?;
            Ok(data)
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn plain_ranges_read_only_requested_bytes_and_stop_at_block_boundaries() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::init(tmp.path()).await.unwrap();
        let id = Uuid::new_v4().to_string();
        let bytes: Vec<u8> = (0..BLOCK * 2 + 17).map(|i| (i % 251) as u8).collect();
        let mut writer = store.write(&id, None).await.unwrap();
        writer.push(&bytes).await.unwrap();
        let length = writer.finish().await.unwrap();
        let mut reader = store.read(&id, None, length).await.unwrap();
        for (start, end, stop) in [
            (BLOCK + 37, BLOCK + 4132, BLOCK + 4133),
            (0, 0, 1),
            (BLOCK - 3, BLOCK + 9, BLOCK),
            (BLOCK, BLOCK + 9, BLOCK + 10),
            (BLOCK * 2 + 16, BLOCK * 2 + 16, BLOCK * 2 + 17),
        ] {
            let part = reader.part(start as u64, end as u64).await.unwrap();
            assert_eq!(part, bytes[start..stop]);
            // 返回内容正确也可能多读了整块，检查实际读到的文件位置。
            assert_eq!(reader.file.stream_position().await.unwrap(), stop as u64);
        }
        assert!(reader.part(1, 0).await.is_err());
        assert!(reader.part(0, length).await.is_err());
    }

    #[tokio::test]
    async fn cross_chunk_and_tamper() {
        let tmp = tempfile::tempdir().unwrap();
        let s = Store::init(tmp.path()).await.unwrap();
        for key in [Some(yo_crypto::random()), None] {
            let id = Uuid::new_v4().to_string();
            let mut w = s.write(&id, key.clone()).await.unwrap();
            w.push(&vec![4u8; BLOCK - 1]).await.unwrap();
            w.push(&[7, 8, 9]).await.unwrap();
            let n = w.finish().await.unwrap();
            let mut r = s.read(&id, key.clone(), n).await.unwrap();
            assert_eq!(r.part(n - 4, n - 1).await.unwrap(), [4, 7]);
            assert_eq!(r.part(n - 2, n - 1).await.unwrap(), [8, 9]);
            assert!(r.part(n, n).await.is_err());
            if key.is_some() {
                assert!(s.read(&id, Some(yo_crypto::random()), n).await.is_err());
                let path = s.path(&id).unwrap();
                let mut raw = fs::read(&path).await.unwrap();
                assert!(!raw.windows(64).any(|x| x == [4; 64]));
                raw[90] ^= 1;
                fs::write(&path, &raw).await.unwrap();
                assert!(r.part(0, 1).await.is_err());
                raw.pop();
                fs::write(&path, raw).await.unwrap();
                assert!(s.read(&id, key, n).await.is_err());
            }
        }
    }

    #[tokio::test]
    async fn blocks_cannot_change_position_or_version() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::init(tmp.path()).await.unwrap();
        let key = Some(yo_crypto::random());
        let id = Uuid::new_v4().to_string();
        let mut w = store.write(&id, key.clone()).await.unwrap();
        w.push(&vec![8; BLOCK * 2]).await.unwrap();
        let size = w.finish().await.unwrap();
        let path = store.path(&id).unwrap();
        let mut raw = fs::read(&path).await.unwrap();
        let next = Uuid::new_v4().to_string();
        fs::write(store.path(&next).unwrap(), &raw).await.unwrap();
        assert!(store.read(&next, key.clone(), size).await.is_err());
        raw[..2 * (BLOCK + OVERHEAD)].rotate_left(BLOCK + OVERHEAD);
        fs::write(path, raw).await.unwrap();
        let mut r = store.read(&id, key, size).await.unwrap();
        assert!(r.part(0, 4).await.is_err());
        assert!(r.part(BLOCK as u64, size - 1).await.is_err());
    }
}
