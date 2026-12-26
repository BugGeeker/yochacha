// Poppler reads a fresh, bounded stream per invocation. No decrypted copy in
// the library, no document paths in process arguments, no shell.
use super::Task;
use crate::{
    http::error::{Result, bad},
    objects::file_key,
};
use std::process::Stdio;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    time::{Duration, timeout},
};

static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
impl Task<'_> {
    async fn poppler(&self, bin: &str, args: &[&str]) -> Result<Vec<u8>> {
        let failure = || bad("无法读取 PDF，请检查文件或打开口令");
        let fk = file_key(
            self.a,
            &self.orig.v,
            self.g.key.as_ref(),
            self.orig.wrapped.clone(),
        )?;
        let mut file = self
            .app
            .store
            .read(&self.orig.v, fk, self.orig.size)
            .await?;
        let mut command = yo_media::command(bin);
        command
            .env("LC_ALL", "C")
            .args(args)
            .arg("-")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(all(target_os = "linux", target_env = "gnu"))]
        unsafe {
            command.pre_exec(|| {
                let limit = libc::rlimit {
                    rlim_cur: 2u64 << 30,
                    rlim_max: 2u64 << 30,
                };
                if libc::setrlimit(libc::RLIMIT_AS, &limit) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let mut child = command
            .spawn()
            .map_err(|_| bad("请安装 Poppler 工具后重试"))?;
        let mut input = child.stdin.take().unwrap();
        let mut output = child.stdout.take().unwrap().take(4 << 20);
        let mut stderr = child.stderr.take().unwrap();
        let diagnostic = async {
            // Drain parser diagnostics without retaining metadata or file names.
            let mut prefix = Vec::new();
            (&mut stderr)
                .take(4096)
                .read_to_end(&mut prefix)
                .await
                .map_err(|_| failure())?;
            tokio::io::copy(&mut stderr, &mut tokio::io::sink())
                .await
                .map_err(|_| failure())?;
            Ok(String::from_utf8_lossy(&prefix).contains("Incorrect password"))
        };
        let mut bytes = Vec::new();
        let write = async {
            let mut at = 0;
            while at < self.orig.size {
                self.g.check()?;
                let part = file.part(at, self.orig.size - 1).await?;
                if part.is_empty() {
                    return Err(failure());
                }
                input.write_all(&part).await.map_err(|_| failure())?;
                at += part.len() as u64;
            }
            drop(input);
            Ok(())
        };
        let read = async {
            let n = output
                .read_to_end(&mut bytes)
                .await
                .map_err(|_| failure())?;
            if n == 4 << 20 {
                return Err(failure());
            }
            Ok(child.wait().await.map_err(|_| failure())?.success())
        };
        let (_, success, locked) = tokio::try_join!(write, read, diagnostic)?;
        if !success {
            return Err(bad(if locked {
                "需要打开口令"
            } else {
                "PDF 文件已损坏或格式无效"
            }));
        }
        self.g.check()?;
        Ok(bytes)
    }
    pub(super) async fn pdf_thumb(&self) -> Result<Vec<u8>> {
        let _permit = SLOTS.acquire().await.unwrap();
        self.g.check()?;
        timeout(Duration::from_secs(90), async {
            let info = self.poppler("pdfinfo", &["-f", "1", "-l", "1"]).await?;
            let pages = String::from_utf8_lossy(&info)
                .lines()
                .rev()
                .find_map(|line| line.strip_prefix("Pages:")?.trim().parse::<i64>().ok())
                .filter(|v| *v > 0)
                .ok_or_else(|| bad("PDF 文件已损坏或格式无效"))?;
            if pages > 50000 {
                return Err(bad("PDF 页数超出限制"));
            }
            let data = self
                .poppler("pdftoppm", &["-singlefile", "-scale-to", "960", "-png"])
                .await?;
            let (w, h, thumb) =
                tokio::task::spawn_blocking(move || yo_media::thumbnail(&data)).await??;
            self.g.check()?;
            let mut tx = self.app.transaction().await?;
            sqlx::query("UPDATE assets SET width=?,height=?,pdf_pages=? WHERE id=?")
                .bind(w)
                .bind(h)
                .bind(pages)
                .bind(self.a)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            Ok(thumb)
        })
        .await
        .map_err(|_| bad("PDF 处理超时"))?
    }
}
