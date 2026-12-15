use crate::http::error::Result;
use crate::jobs::work::{Failure, Object, Task};
use crate::objects::file_key;

impl Task<'_> {
    pub(super) async fn image_bytes(&self) -> Result<Vec<u8>> {
        self.g.check()?;
        if self.orig.size > 128 << 20 {
            return Err(Failure::Probe.into());
        }
        let fk = file_key(
            self.a,
            &self.orig.v,
            self.g.key.as_ref(),
            self.orig.wrapped.clone(),
        )?;
        let mut reader = self
            .app
            .store
            .read(&self.orig.v, fk, self.orig.size)
            .await?;
        let mut data = Vec::with_capacity(self.orig.size as usize);
        while (data.len() as u64) < self.orig.size {
            self.g.check()?;
            data.extend(reader.part(data.len() as u64, self.orig.size - 1).await?);
        }
        Ok(data)
    }
    pub(super) async fn image(&self, mime: &str) -> Result<Option<Object>> {
        let data = if mime == "image/avif" {
            let f = self.input(&self.orig, "mov").await?;
            let info = f.probe().await?;
            self.meta(info.width, info.height, 0.).await?;
            f.still().await?
        } else {
            self.image_bytes().await?
        };
        self.progress(15).await?;
        let out = tokio::task::spawn_blocking(move || yo_media::picture(data, true)).await??;
        self.progress(55).await?;
        if mime != "image/avif" {
            self.meta(out.width, out.height, 0.).await?;
        }
        if self.existing("thumb").await?.is_none() {
            self.save("thumb", "image/webp", &out.thumb, None).await?;
        }
        if let Some(reading) = out.reading
            && self.existing("reading").await?.is_none()
        {
            self.save("reading", "image/webp", &reading, None).await?;
        }
        self.progress(75).await?;
        if mime == "image/avif" || !out.simple {
            return Ok(None);
        }
        if let Some((data, mime)) = out.display {
            if data.len() as u64 >= self.orig.size {
                return Ok(None);
            }
            if let Some(obj) = self.existing("display").await? {
                return Ok(Some(obj));
            }
            return Ok(Some(self.save("display", mime, &data, None).await?));
        }
        Ok(None)
    }
}
