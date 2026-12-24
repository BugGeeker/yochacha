use super::{Failure, Info, Input, Object, Outcome, Task};
use crate::http::error::Result;
use crate::imports::settings::{Quality, VideoFormat, VideoSettings};
use crate::jobs::JobStage;
use yo_media::VideoEncoder;

fn dimensions(w: i64, h: i64, limit: Option<u16>) -> (i64, i64) {
    let scale = limit.map_or(1., |r| {
        let short = f64::from(r);
        (short / w.min(h) as f64)
            .min((short * 16. / 9.) / w.max(h) as f64)
            .min(1.)
    });
    let even = |n: i64| ((n as f64 * scale / 2.).floor() as i64).max(1) * 2;
    (even(w), even(h))
}
impl Task<'_> {
    async fn encode(
        &self,
        src: &Input,
        info: &Info,
        encoder: VideoEncoder,
        quality: Option<Quality>,
        size: (i64, i64),
    ) -> Result<Object> {
        let av1 = matches!(encoder, VideoEncoder::Av1(_));
        let crf = match (av1, quality.unwrap_or_default()) {
            (true, Quality::High) => 24,
            (true, Quality::Balanced) => 32,
            (true, Quality::Small) => 40,
            (false, Quality::High) => 18,
            (false, Quality::Balanced) => 23,
            (false, Quality::Small) => 28,
        };
        let (v, wrapped, mut writer) = self.writer().await?;
        let result = async {
            self.stage(JobStage::Encoding);
            let verification = src.video(encoder, crf, size, &mut writer).await?;
            self.stage(JobStage::Verifying);
            let checksum = writer.checksum();
            let obj = Object {
                v: v.clone(),
                wrapped,
                size: writer.finish().await?,
            };
            let out = self.input(&obj, "mov").await?;
            let check = out.probe().await?;
            if check.codec != if av1 { "av1" } else { "h264" }
                || !check.mp4_audio
                || check.audio != info.audio
                || check.duration <= 0.
                || (info.duration - check.duration).abs() > 0.5
                || (check.width, check.height) != size
            {
                return Err(Failure::Verify.into());
            }
            // Streaming verifies the same bytes hashed by Writer. The stored
            // candidate is still probed here and fully reread against that
            // digest in cleanup::verify before it can become the main file.
            verification.verify(&out, check.duration).await?;
            self.publish(&obj, "candidate", "video/mp4", checksum, None, None)
                .await?;
            Ok(obj)
        }
        .await;
        if result.is_err() {
            crate::objects::discard_staged(self.app, &v).await;
        }
        result
    }
    pub(super) async fn video(&self, mime: &str, settings: VideoSettings) -> Result<Outcome> {
        let src = self
            .input(
                &self.orig,
                if matches!(mime, "video/webm" | "video/x-matroska") {
                    "matroska"
                } else {
                    "mov"
                },
            )
            .await?;
        let info = src.probe().await?;
        let pixels = (info.width as u64).saturating_mul(info.height as u64);
        let size = dimensions(info.width, info.height, settings.resolution);
        let resized = size != (info.width, info.height);
        let same_format = mime == "video/mp4"
            && matches!(
                (settings.format, info.codec.as_str()),
                (VideoFormat::H264, "h264") | (VideoFormat::Av1, "av1")
            );
        let supported = info.simple && info.duration > 0.;
        let passthrough = same_format && info.mp4_audio && settings.quality.is_none() && !resized;
        self.stage(JobStage::WaitingResources);
        let resources = &self.app.resources;
        let (_memory, av1) = if settings.format == VideoFormat::Av1 && supported && !passthrough {
            let target = (size.0 as u64).saturating_mul(size.1 as u64);
            let (memory, level) = resources.reserve_av1(pixels, target).await?;
            (memory, Some(level))
        } else {
            (resources.reserve(Some(pixels), 0, true).await?, None)
        };
        self.g.check()?;
        self.stage(JobStage::Previews);
        self.meta(info.width, info.height, info.duration).await?;
        if self.existing("thumb").await?.is_none() {
            let (thumb, _) = src.poster(info.duration).await?;
            self.save("thumb", "image/webp", &thumb, None).await?;
        }
        self.progress(20).await?;
        if settings.format == VideoFormat::Original {
            return Ok(Outcome::source(None));
        }
        if !supported {
            return Ok(Outcome::source(Some("视频含特殊轨道或色彩信息")));
        }
        if passthrough {
            return Ok(Outcome::source(None));
        }
        let encoder = av1.map_or(VideoEncoder::H264, VideoEncoder::Av1);
        match self
            .encode(&src, &info, encoder, settings.quality, size)
            .await
        {
            Ok(obj) => {
                self.meta(size.0, size.1, info.duration).await?;
                Ok(Outcome::converted(obj, same_format, resized))
            }
            Err(e) if e.0 == axum::http::StatusCode::UNPROCESSABLE_ENTITY => {
                self.g.check()?;
                src.validate().await?;
                Ok(Outcome::source(Some("视频转换失败")))
            }
            Err(e) => Err(e),
        }
    }
}

#[test]
fn bound_respects_orientation() {
    assert_eq!(dimensions(2160, 3840, Some(1080)), (1080, 1920));
    assert_eq!(dimensions(3840, 2160, Some(1080)), (1920, 1080));
    assert_eq!(dimensions(1280, 720, Some(1080)), (1280, 720));
}
