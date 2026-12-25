use crate::http::error::Result;
use crate::jobs::JobStage;
use crate::jobs::work::{Failure, Task};
use crate::objects::file_key;
use axum::body::Bytes;
use std::sync::Arc;
type Memory = Arc<crate::jobs::Reservation>;
pub(super) struct Rendered {
    pub picture: yo_media::Picture,
    pub source_size: Option<(i64, i64)>,
    pub memory: Memory,
}

impl Task<'_> {
    // Repair and legacy migration have no trusted dimensions yet.
    pub(super) async fn source_thumbnail(&self) -> Result<(i64, i64, Vec<u8>)> {
        let memory = self
            .app
            .resources
            .reserve(None, self.orig.size, false)
            .await?;
        let budget = crate::jobs::Resources::decode_budget(&memory, self.orig.size);
        if budget == 0 {
            return Err(memory.failure(Failure::ImageTooLarge));
        }
        let data = self.image_bytes().await?;
        tokio::task::spawn_blocking(move || {
            yo_media::thumbnail_with_budget(&data, budget).map_err(|e| memory.failure(e))
        })
        .await?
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
        pixels: yo_media::ImageHint,
    ) -> Result<super::Outcome> {
        let Rendered {
            picture: out,
            source_size,
            memory,
        } = self.render(mime, settings, pixels, None).await?;
        let budget = crate::jobs::Resources::decode_budget(&memory, self.orig.size);
        if self.existing("thumb").await?.is_none() {
            self.save("thumb", "image/webp", &out.thumb, None).await?;
        }
        let original_size = source_size.unwrap_or((out.width, out.height));
        let Some((data, output_mime)) = out.output else {
            self.meta(original_size.0, original_size.1, 0.).await?;
            return Ok(super::Outcome {
                reading: out.reading,
                ..super::Outcome::source(out.fallback)
            });
        };
        self.meta(out.width, out.height, 0.).await?;
        match self.save("candidate", output_mime, &data, None).await {
            Ok(obj) => Ok(super::Outcome {
                reading: out.reading,
                ..super::Outcome::converted(obj, mime == output_mime, out.resized)
            }),
            Err(err) if err.0 == axum::http::StatusCode::UNPROCESSABLE_ENTITY => {
                if let Some((w, h)) = source_size {
                    self.meta(w, h, 0.).await?
                } else {
                    let bytes = self.image_bytes().await?;
                    let (w, h, _) = tokio::task::spawn_blocking(move || {
                        yo_media::thumbnail_with_budget(&bytes, budget)
                            .map_err(|e| memory.failure(e))
                    })
                    .await??;
                    self.meta(w, h, 0.).await?;
                }
                Ok(super::Outcome::source(Some("转换结果无法验证")))
            }
            Err(e) => Err(e),
        }
    }
    pub(super) async fn render(
        &self,
        mime: &str,
        settings: crate::imports::settings::ImageSettings,
        pixels: yo_media::ImageHint,
        direct: Option<(Bytes, Memory)>,
    ) -> Result<Rendered> {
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
            let src = match &direct {
                Some((data, _)) => super::Input::memory(data.clone(), self.g).await?,
                None => self.input(&self.orig, "mov").await?,
            };
            let info = src.probe().await?;
            if info.codec != "av1" || info.audio != 0 {
                return Err(Failure::Probe.into());
            }
            let area = info
                .width
                .checked_mul(info.height)
                .and_then(|n| u64::try_from(n).ok());
            memory = match &direct {
                Some((_, permit)) => permit.clone(),
                None => {
                    self.stage(JobStage::WaitingResources);
                    self.app
                        .resources
                        .reserve(area, self.orig.size, false)
                        .await?
                }
            };
            self.g.check()?;
            if area.is_none_or(|n| {
                n.saturating_mul(4) > crate::jobs::Resources::decode_budget(&memory, self.orig.size)
            }) {
                return Err(memory.failure(Failure::ImageTooLarge));
            }
            self.stage(JobStage::Decoding);
            source_size = Some((info.width, info.height));
            let convert = output != Output::Original
                || quality.is_some()
                || width.is_some_and(|w| i64::from(w) < info.width);
            let full = if convert {
                let bytes = match &direct {
                    Some((bytes, _)) => bytes.clone(),
                    None => Bytes::from(self.image_bytes().await?),
                };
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
                Bytes::from(frame)
            } else {
                if convert {
                    notice = Some("无法安全转换 AVIF")
                }
                output = Output::Original;
                quality = None;
                width = None;
                Bytes::from(src.still().await?)
            }
        } else {
            memory = match &direct {
                Some((_, permit)) => permit.clone(),
                None => {
                    self.stage(JobStage::WaitingResources);
                    self.app
                        .resources
                        .reserve_picture(pixels, self.orig.size, &settings, self.trace.as_deref())
                        .await?
                }
            };
            self.g.check()?;
            if crate::jobs::Resources::decode_budget(&memory, self.orig.size) == 0 {
                return Err(memory.failure(Failure::ImageTooLarge));
            }
            self.stage(JobStage::Reading);
            match &direct {
                Some((bytes, _)) => bytes.clone(),
                None => Bytes::from(self.image_bytes().await?),
            }
        };
        if let Some(plan) = memory.avif_output() {
            output = plan;
        }
        if direct.is_none() {
            self.progress(15).await?;
        } else {
            self.g.check()?;
        }
        // Cancellation cannot stop a running blocking codec. Keep the reservation
        // until both the codec and the async publication path have returned.
        let budget = crate::jobs::Resources::decode_budget(&memory, data.len() as u64);
        let encoding = memory.clone();
        let trace = self.trace.clone();
        let mut out = tokio::task::spawn_blocking(move || {
            // The first preview begins after decode. The original RGB frame
            // stays live through both previews and the full-size WebP encode.
            let frame = std::cell::OnceCell::new();
            yo_media::picture_observed(data, output, width, quality, avif, budget, |s| {
                if s == yo_media::PictureStage::Previews {
                    frame.get_or_init(|| encoding.decoded_frame());
                }
                if let Some(t) = &trace {
                    t.set(s.into());
                }
            })
            .map_err(|e| encoding.failure(e))
        })
        .await??;
        if direct.is_none() {
            self.progress(60).await?;
        } else {
            self.g.check()?;
        }
        self.stage(JobStage::Writing);
        out.fallback = out.fallback.or(notice);
        Ok(Rendered {
            picture: out,
            source_size,
            memory,
        })
    }
}
