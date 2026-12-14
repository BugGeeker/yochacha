use crate::http::error::Result;
use crate::jobs::work::{Failure, Info, Input, Object, Task};

impl Task<'_> {
    pub(super) async fn verify_video(&self, obj: &Object, orig: &Info, codec: &str) -> Result<()> {
        let output = self.input(obj, "mov").await?;
        let info = output.probe().await?;
        if info.codec != codec
            || info.audio != orig.audio.min(1)
            || info.duration <= 0.
            || (orig.duration > 0. && (info.duration - orig.duration).abs() > 0.5)
            || !(0..=1).contains(&(info.width - orig.width))
            || !(0..=1).contains(&(info.height - orig.height))
        {
            return Err(Failure::Verify.into());
        }
        output.validate().await?;
        Ok(())
    }
    pub(super) async fn encode(&self, source: &Input, info: &Info, codec: &str) -> Result<Object> {
        if let Some(existing) = self.existing(codec).await? {
            self.verify_video(&existing, info, codec).await?;
            return Ok(existing);
        }
        let (v, wrapped, mut w) = self.writer().await?;
        source.video(codec == "av1", &mut w).await?;
        let checksum = w.checksum();
        let obj = Object {
            v,
            wrapped,
            size: w.finish().await?,
        };
        if let Err(e) = self.verify_video(&obj, info, codec).await {
            let _ = self.app.store.delete(&obj.v).await;
            return Err(e);
        }
        self.publish(&obj, codec, "video/mp4", checksum, None, None)
            .await?;
        Ok(obj)
    }
    pub(super) async fn video(&self, mime: &str) -> Result<Option<Object>> {
        let src = self
            .input(
                &self.orig,
                if mime == "video/webm" {
                    "matroska"
                } else {
                    "mov"
                },
            )
            .await?;
        let info = src.probe().await?;
        self.meta(info.width, info.height, info.duration).await?;
        self.progress(8).await?;
        if self.existing("thumb").await?.is_none() {
            let (thumb, _) = src.poster(info.duration).await?;
            self.save("thumb", "image/webp", &thumb, None).await?;
        }
        self.progress(20).await?;
        self.encode(&src, &info, "h264").await?;
        self.progress(48).await?;
        let primary = self.encode(&src, &info, "av1").await?;
        self.progress(94).await?;
        Ok((info.simple && info.duration > 0.).then_some(primary))
    }
}
