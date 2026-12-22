use crate::http::error::Result;
use crate::jobs::work::{Failure, Task};
use crate::objects::file_key;

impl Task<'_> {
    // Repair and legacy migration have no trusted dimensions yet.
    pub(super) async fn source_thumbnail(&self) -> Result<(i64, i64, Vec<u8>)> {
        let memory = self
            .app
            .resources
            .reserve(None, self.orig.size, false)
            .await;
        let budget = crate::jobs::Resources::decode_budget(&memory, self.orig.size);
        if budget == 0 {
            return Err(Failure::ImageTooLarge.into());
        }
        let data = self.image_bytes().await?;
        Ok(tokio::task::spawn_blocking(move || {
            let _permit = memory;
            yo_media::thumbnail_with_budget(&data, budget)
        })
        .await??)
    }

    pub(super) async fn image_bytes(&self) -> Result<Vec<u8>> {
        self.g.check()?;
        if self.orig.size > 128 << 20 {
            return Err(Failure::ImageTooLarge.into());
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
            let bytes = reader.part(data.len() as u64, self.orig.size - 1).await?;
            if bytes.is_empty() {
                return Err(Failure::Verify.into());
            }
            data.extend(bytes);
        }
        Ok(data)
    }
    pub(super) async fn image(
        &self,
        mime: &str,
        settings: crate::imports::settings::ImageSettings,
        pixels: Option<u64>,
    ) -> Result<super::Outcome> {
        use crate::imports::settings::ImageFormat;
        use yo_media::Output;
        let memory;
        let avif = mime == "image/avif";
        let mut output = match settings.format {
            ImageFormat::Original => Output::Original,
            ImageFormat::Avif => Output::Avif,
            ImageFormat::Webp => Output::Webp,
        };
        if matches!(
            (mime, output),
            ("image/avif", Output::Avif) | ("image/webp", Output::Webp)
        ) {
            // The normal original path still handles explicit quality or downsizing.
            output = Output::Original;
        }
        let mut notice = None;
        let mut width = settings.max_width;
        let mut quality = settings.quality;
        let mut source_size = None;
        let data = if avif {
            let src = self.input(&self.orig, "mov").await?;
            let info = src.probe().await?;
            if info.codec != "av1" || info.audio != 0 {
                return Err(Failure::Probe.into());
            }
            let area = info
                .width
                .checked_mul(info.height)
                .and_then(|n| u64::try_from(n).ok());
            memory = self
                .app
                .resources
                .reserve(area, self.orig.size, false)
                .await;
            self.g.check()?;
            source_size = Some((info.width, info.height));
            let convert = output != Output::Original
                || quality.is_some()
                || width.is_some_and(|w| i64::from(w) < info.width);
            let full = if convert {
                let bytes = self.image_bytes().await?;
                let protected = !info.still_sdr || !yo_media::simple_avif(&bytes);
                drop(bytes);
                if protected {
                    None
                } else {
                    src.full_frame(&info).await.ok()
                }
            } else {
                None
            };
            if let Some(frame) = full {
                frame
            } else {
                if convert {
                    notice = Some("无法安全转换 AVIF，已保留原文件")
                }
                output = Output::Original;
                quality = None;
                width = None;
                src.still().await?
            }
        } else {
            memory = self
                .app
                .resources
                .reserve(pixels, self.orig.size, false)
                .await;
            self.g.check()?;
            if crate::jobs::Resources::decode_budget(&memory, self.orig.size) == 0 {
                return Err(Failure::ImageTooLarge.into());
            }
            self.image_bytes().await?
        };
        self.progress(15).await?;
        // Cancellation cannot stop a running blocking codec. Keep the reservation
        // until both the codec and the async publication path have returned.
        let budget = crate::jobs::Resources::decode_budget(&memory, data.len() as u64);
        let encoding = memory.clone();
        let out = tokio::task::spawn_blocking(move || {
            let _permit = encoding;
            yo_media::picture_with_budget(data, output, width, quality, avif, budget)
        })
        .await??;
        self.progress(60).await?;
        if self.existing("thumb").await?.is_none() {
            self.save("thumb", "image/webp", &out.thumb, None).await?;
        }
        let original_size = source_size.unwrap_or((out.width, out.height));
        let Some((data, mime)) = out.output else {
            self.meta(original_size.0, original_size.1, 0.).await?;
            return Ok(super::Outcome {
                reading: out.reading,
                ..super::Outcome::source(out.fallback.or(notice))
            });
        };
        self.meta(out.width, out.height, 0.).await?;
        match self.save("candidate", mime, &data, None).await {
            Ok(obj) => Ok(super::Outcome {
                reading: out.reading,
                ..super::Outcome::converted(obj)
            }),
            Err(err) if err.0 == axum::http::StatusCode::UNPROCESSABLE_ENTITY => {
                if let Some((w, h)) = source_size {
                    self.meta(w, h, 0.).await?
                } else {
                    let bytes = self.image_bytes().await?;
                    let (w, h, _) = tokio::task::spawn_blocking(move || {
                        let _permit = memory;
                        yo_media::thumbnail_with_budget(&bytes, budget)
                    })
                    .await??;
                    self.meta(w, h, 0.).await?;
                }
                Ok(super::Outcome::source(Some(
                    "转换结果无法验证，已保留原文件",
                )))
            }
            Err(e) => Err(e),
        }
    }
}
