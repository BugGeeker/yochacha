//! YCB1 以固定大小分块顺序写入。元信息、文件头与结束记录都是独立帧。
use crate::backup::{Control, free, invalid, sync_dir, uuid};
use crate::db::migrations::SCHEMA;
use crate::http::error::{Result, bad};
use crate::state::{App, id, now};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::{Row, SqlitePool};
use std::path::Path as FsPath;
use std::path::PathBuf;
use tokio::fs;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWrite, AsyncWriteExt};
use yo_crypto as crypto;
use yo_crypto::Key;
use zeroize::Zeroizing;
const BLOCK: usize = 1 << 20;
const MAGIC: &[u8; 4] = b"YCB1";

#[derive(Serialize, Deserialize, PartialEq, Debug, utoipa::ToSchema)]
pub struct Manifest {
    pub snapshot: String,
    pub created: i64,
    pub schema: i64,
    pub users: i64,
    pub assets: i64,
    pub collections: i64,
    pub files: u64,
    pub db: u64,
    pub media: u64,
    pub encrypted: bool,
}

impl Manifest {
    pub fn total(&self) -> Result<u64> {
        self.db
            .checked_add(self.media)
            .filter(|n| *n <= i64::MAX as u64)
            .ok_or_else(invalid)
    }
}

pub async fn inventory(db: &SqlitePool) -> Result<Vec<(String, u64)>> {
    let mut files = vec![];
    for r in sqlx::query("SELECT id,size,wrapped IS NOT NULL FROM variants ORDER BY id")
        .fetch_all(db)
        .await?
    {
        let name: String = r.try_get(0)?;
        uuid(&name)?;
        let size = u64::try_from(r.try_get::<i64, _>(1)?).map_err(|_| invalid())?;
        if size == 0 || size > 1 << 40 {
            return Err(invalid());
        }
        let extra = if r.try_get::<bool, _>(2)? {
            size.div_ceil(yo_storage::BLOCK as u64) * crypto::OVERHEAD as u64
                + 16
                + crypto::OVERHEAD as u64
        } else {
            0
        };
        files.push((name, size + extra))
    }
    Ok(files)
}

fn object(root: &FsPath, name: &str) -> Result<PathBuf> {
    Ok(root.join(uuid(name)?.simple().to_string()))
}

struct Snapshot {
    manifest: Manifest,
    entries: Vec<(String, u64)>,
    db: tempfile::TempDir,
    media: tempfile::TempDir,
}

async fn snapshot(app: &App, task: &str) -> Result<Snapshot> {
    let c = &app.backup;
    let db = tempfile::Builder::new()
        .prefix(&format!("snapshot-{task}-"))
        .tempdir_in(&c.temp)?;
    let media = tempfile::Builder::new()
        .prefix(&format!(".yo-snapshot-{task}-"))
        .tempdir_in(c.media())?;
    let file = db.path().join("library.sqlite");
    // 只等到不可变对象有独立引用。传输期间不占用业务库连接，也不阻塞清理。
    let _hold = c.unlink.write().await;
    let created = now();
    sqlx::query("VACUUM INTO ?")
        .bind(file.to_str().ok_or_else(invalid)?)
        .execute(&app.db)
        .await?;
    let copy = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(&file)
                .pragma("secure_delete", "ON"),
        )
        .await?;
    // Browser download tickets belong to this installation only.
    sqlx::query("DELETE FROM zip_downloads")
        .execute(&copy)
        .await?;
    let entries = inventory(&copy).await?;
    let (schema,users,assets,collections):(i64,i64,i64,i64)=sqlx::query_as("SELECT (SELECT user_version FROM pragma_user_version),(SELECT count(*) FROM users),(SELECT count(*) FROM assets WHERE original_size IS NOT NULL),(SELECT count(*) FROM collections)").fetch_one(&copy).await?;
    copy.close().await;
    let mut size = 0u64;
    for (i, (name, n)) in entries.iter().enumerate() {
        let src = object(&c.media(), name)?;
        let dst = object(media.path(), name)?;
        let meta = fs::symlink_metadata(&src).await?;
        if !meta.is_file() || meta.len() != *n {
            return Err(bad("媒体文件缺失或长度不符"));
        }
        if fs::hard_link(&src, &dst).await.is_err() {
            fs::copy(src, dst).await?;
        }
        size = size.checked_add(*n).ok_or_else(invalid)?;
        if i % 128 == 0 {
            c.progress(task, "snapshot", i as u64, entries.len() as u64)
                .await?
        }
    }
    Ok(Snapshot {
        manifest: Manifest {
            snapshot: id(),
            created,
            schema,
            users,
            assets,
            collections,
            files: entries.len() as u64,
            db: file.metadata()?.len(),
            media: size,
            encrypted: false,
        },
        entries,
        db,
        media,
    })
}

struct Codec {
    key: Option<Key>,
    index: u64,
    header: String,
}

impl Codec {
    async fn new(pass: Option<Zeroizing<String>>, salt: [u8; 32]) -> Result<Self> {
        let key = if let Some(s) = pass {
            if s.is_empty() || s.len() > 1024 {
                return Err(bad("请输入备份密码"));
            }
            Some(tokio::task::spawn_blocking(move || crypto::derive(&s, &salt)).await??)
        } else {
            None
        };
        Ok(Self {
            key,
            index: 0,
            header: format!("YCB1/{:x}", Sha256::digest(salt)),
        })
    }
    fn context(&mut self) -> String {
        self.index += 1;
        format!("{}/{}", self.header, self.index)
    }
    async fn write<W: AsyncWrite + Unpin>(&mut self, w: &mut W, buf: Vec<u8>) -> Result<()> {
        let context = self.context();
        let key = self.key.clone();
        let frame = tokio::task::spawn_blocking(move || -> Result<_> {
            if let Some(k) = key {
                Ok(crypto::seal(&k, &context, &buf)?)
            } else {
                let mut out = buf;
                let h = Sha256::new()
                    .chain_update(context)
                    .chain_update(&out)
                    .finalize();
                out.extend_from_slice(&h);
                Ok(out)
            }
        })
        .await??;
        w.write_u32(frame.len() as u32).await?;
        w.write_all(&frame).await?;
        Ok(())
    }
    async fn read(&mut self, r: &mut File) -> Result<Vec<u8>> {
        let n = r.read_u32().await? as usize;
        if !(32..=BLOCK + crypto::OVERHEAD).contains(&n) {
            return Err(invalid());
        }
        let mut data = vec![0; n];
        r.read_exact(&mut data).await?;
        let context = self.context();
        let key = self.key.clone();
        tokio::task::spawn_blocking(move || {
            if let Some(k) = key {
                return crypto::open(&k, &context, &data)
                    .map(|v| v.to_vec())
                    .map_err(|_| invalid());
            }
            let digest = data.split_off(n - 32);
            if Sha256::new()
                .chain_update(context)
                .chain_update(&data)
                .finalize()[..]
                != digest
            {
                return Err(invalid());
            }
            Ok(data)
        })
        .await?
    }
}

pub async fn encode<W: AsyncWrite + Unpin>(
    app: &App,
    task: &str,
    pass: Option<Zeroizing<String>>,
    out: &mut W,
    volume: Option<&FsPath>,
) -> Result<u64> {
    let mut snap = snapshot(app, task).await?;
    snap.manifest.encrypted = pass.is_some();
    let total = snap.manifest.total()?;
    if let Some(dir) = volume
        && free(dir)? < total
    {
        return Err(bad("备份目录空间不足"));
    }
    let salt = *crypto::random();
    out.write_all(MAGIC).await?;
    out.write_u8(pass.is_some() as u8).await?;
    out.write_all(&salt).await?;
    let mut codec = Codec::new(pass, salt).await?;
    codec
        .write(
            out,
            serde_json::to_vec(&snap.manifest).map_err(|_| invalid())?,
        )
        .await?;
    let mut done = 0;
    let mut mark = 0;
    app.backup.progress(task, "packing", 0, total).await?;
    for (name, size) in std::iter::once((String::new(), snap.manifest.db)).chain(snap.entries) {
        let path = if name.is_empty() {
            snap.db.path().join("library.sqlite")
        } else {
            object(snap.media.path(), &name)?
        };
        codec
            .write(
                out,
                serde_json::to_vec(&(&name, size)).map_err(|_| invalid())?,
            )
            .await?;
        let mut input = File::open(path).await?;
        let mut left = size;
        let mut hash = Sha256::new();
        while left > 0 {
            let mut buf = vec![0; left.min(BLOCK as u64) as usize];
            input.read_exact(&mut buf).await?;
            hash.update(&buf);
            left -= buf.len() as u64;
            done += buf.len() as u64;
            codec.write(out, buf).await?;
            if done - mark >= BLOCK as u64 {
                app.backup.progress(task, "packing", done, total).await?;
                mark = done;
            }
        }
        codec.write(out, hash.finalize().to_vec()).await?;
    }
    codec
        .write(
            out,
            format!("end/{}/{done}", snap.manifest.snapshot).into_bytes(),
        )
        .await?;
    out.flush().await?;
    Ok(done)
}

pub struct Reader {
    pub manifest: Manifest,
    codec: Codec,
    file: File,
}

impl Reader {
    pub async fn open(mut file: File, pass: Option<Zeroizing<String>>) -> Result<Self> {
        let mut magic = [0; 4];
        file.read_exact(&mut magic).await?;
        if &magic != MAGIC {
            return Err(invalid());
        }
        let encrypted = match file.read_u8().await? {
            0 => false,
            1 => true,
            _ => return Err(invalid()),
        };
        if encrypted != pass.is_some() {
            return Err(bad("请检查备份包加密选项与密码"));
        }
        let mut salt = [0; 32];
        file.read_exact(&mut salt).await?;
        let mut codec = Codec::new(pass, salt).await?;
        let manifest: Manifest =
            serde_json::from_slice(&codec.read(&mut file).await?).map_err(|_| invalid())?;
        uuid(&manifest.snapshot)?;
        if encrypted != manifest.encrypted
            || !(4..=SCHEMA).contains(&manifest.schema)
            || manifest.db == 0
            || manifest.total()? > file.metadata().await?.len()
        {
            return Err(invalid());
        }
        Ok(Self {
            manifest,
            codec,
            file,
        })
    }
    pub async fn unpack(mut self, c: &Control, task: &str) -> Result<Manifest> {
        let total = self.manifest.total()?;
        let mut done = 0;
        let mut mark = 0;
        for index in 0..=self.manifest.files {
            let (name, size): (String, u64) =
                serde_json::from_slice(&self.codec.read(&mut self.file).await?)
                    .map_err(|_| invalid())?;
            if size == 0 || size > total - done {
                return Err(invalid());
            }
            let path = if index == 0 {
                if !name.is_empty() || size != self.manifest.db {
                    return Err(invalid());
                }
                c.data().join("library.sqlite")
            } else {
                object(&c.media(), &name)?
            };
            let mut out = File::create_new(path).await?;
            let mut hash = Sha256::new();
            let mut left = size;
            while left > 0 {
                let buf = self.codec.read(&mut self.file).await?;
                if buf.len() as u64 != left.min(BLOCK as u64) {
                    return Err(invalid());
                }
                out.write_all(&buf).await?;
                hash.update(&buf);
                left -= buf.len() as u64;
                done += buf.len() as u64;
                if done - mark >= BLOCK as u64 {
                    c.progress(task, "unpacking", done, total).await?;
                    mark = done;
                }
            }
            if hash.finalize()[..] != self.codec.read(&mut self.file).await? {
                return Err(invalid());
            }
            out.flush().await?;
            out.sync_all().await?;
        }
        if done != total
            || self.codec.read(&mut self.file).await?
                != format!("end/{}/{done}", self.manifest.snapshot).as_bytes()
            || self.file.stream_position().await? != self.file.metadata().await?.len()
        {
            return Err(invalid());
        }
        sync_dir(&c.data()).await?;
        sync_dir(&c.media()).await?;
        Ok(self.manifest)
    }
}
