//! 不可变文件。每个完整块独立认证，末尾是认证后的格式、块长和明文总长度。
mod layout;
#[cfg(target_os = "linux")]
mod seekable;
pub use layout::{Migration, PREFIX_DIRS, SnapshotReader, open_object};
use sha2::{Digest, Sha256};
use std::{
    io::{self, SeekFrom},
    path::Path,
    sync::Arc,
};
use tokio::{
    fs::{self, File},
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
};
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
pub struct Store(Arc<layout::Root>);
impl Store {
    pub async fn init(path: &Path) -> Result<Self> {
        fs::create_dir_all(path).await?;
        Self::existing(path).await
    }
    pub async fn write(&self, id: &str, key: Option<Key>) -> Result<Writer> {
        let (file, pending) = self.begin(id).await?;
        Ok(Writer {
            file,
            pending,
            #[cfg(unix)]
            reserve: 0,
            #[cfg(target_os = "linux")]
            seekable: false,
            id: id.to_owned(),
            key,
            hash: Sha256::new(),
            buf: Vec::with_capacity(BLOCK),
            len: 0,
        })
    }
    // Preflight a batch without opening all its files or reading any payload.
    pub async fn check_size(&self, id: &str, encrypted: bool, length: u64) -> Result<()> {
        let disk = self.disk_size(id).await?;
        if disk != Self::encoded_len(length, encrypted)? {
            return Err(Error::Invalid);
        }
        Ok(())
    }
    pub fn encoded_len(length: u64, encrypted: bool) -> Result<u64> {
        if length == 0 {
            return Err(Error::Invalid);
        }
        let extra = if encrypted {
            length.div_ceil(BLOCK as u64) * OVERHEAD as u64 + FOOTER as u64
        } else {
            0
        };
        length.checked_add(extra).ok_or(Error::Invalid)
    }
    pub async fn read(&self, id: &str, key: Option<Key>, length: u64) -> Result<Reader> {
        let mut file = self.open_raw(id).await?;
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
        if disk != Self::encoded_len(length, true)? {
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
        let mut file = self.open_raw(id).await?;
        let disk = file.metadata().await?.len();
        Ok(Self::verify_footer(&mut file, id, key, length, disk)
            .await?
            .to_vec())
    }
}
fn manifest(len: u64) -> Vec<u8> {
    [(BLOCK as u64).to_le_bytes(), len.to_le_bytes()].concat()
}
pub struct Writer {
    file: File,
    pending: layout::Pending,
    #[cfg(unix)]
    reserve: u64,
    #[cfg(target_os = "linux")]
    seekable: bool,
    key: Option<Key>,
    id: String,
    hash: Sha256,
    buf: Vec<u8>,
    pub len: u64,
}
impl Writer {
    #[cfg(unix)]
    pub fn reserve_space(mut self, bytes: u64) -> Self {
        self.reserve = bytes;
        self
    }

    pub async fn push(&mut self, mut data: &[u8]) -> Result<()> {
        #[cfg(target_os = "linux")]
        if self.seekable {
            return Err(Error::Invalid);
        }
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
    #[cfg(unix)]
    fn check_space(&self, bytes: usize) -> Result<()> {
        if self.reserve != 0 {
            // Check the open file, including the last block and encryption footer.
            let stat = rustix::fs::fstatvfs(&self.file).map_err(io::Error::from)?;
            let free = (stat.f_bavail as u64).saturating_mul(stat.f_frsize as u64);
            let need = (bytes + OVERHEAD + FOOTER) as u64;
            if free < self.reserve.saturating_add(need) {
                return Err(io::Error::from(io::ErrorKind::StorageFull).into());
            }
        }
        Ok(())
    }
    async fn chunk(&mut self) -> Result<()> {
        if self.buf.is_empty() {
            return Ok(());
        }
        #[cfg(unix)]
        self.check_space(self.buf.len())?;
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
        #[cfg(unix)]
        File::from_std(self.pending.dir.try_clone()?)
            .sync_all()
            .await?;
        self.pending.keep();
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
    use uuid::Uuid;
    fn path(root: &Path, id: &str) -> std::path::PathBuf {
        let name = id.replace('-', "");
        root.join(&name[..3]).join(name)
    }
    use super::*;
    #[cfg(unix)]
    #[tokio::test]
    async fn reserve_stops_full_blocks_and_short_final_writes() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::init(tmp.path()).await.unwrap();
        for len in [17, BLOCK] {
            let id = Uuid::new_v4().to_string();
            let mut writer = store
                .write(&id, None)
                .await
                .unwrap()
                .reserve_space(u64::MAX);
            let error = if len == BLOCK {
                writer.push(&vec![0; len]).await.unwrap_err()
            } else {
                writer.push(&vec![0; len]).await.unwrap();
                writer.finish().await.unwrap_err()
            };
            assert!(matches!(error, Error::Io(e) if e.kind() == io::ErrorKind::StorageFull));
        }
    }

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
                let path = path(tmp.path(), &id);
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
        let path = path(tmp.path(), &id);
        let mut raw = fs::read(&path).await.unwrap();
        let next = Uuid::new_v4().to_string();
        fs::write(tmp.path().join(next.replace('-', "")), &raw)
            .await
            .unwrap();
        assert!(store.read(&next, key.clone(), size).await.is_err());
        raw[..2 * (BLOCK + OVERHEAD)].rotate_left(BLOCK + OVERHEAD);
        fs::write(path, raw).await.unwrap();
        let mut r = store.read(&id, key, size).await.unwrap();
        assert!(r.part(0, 4).await.is_err());
        assert!(r.part(BLOCK as u64, size - 1).await.is_err());
    }
}
