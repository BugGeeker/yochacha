use super::{Allocation, Cost, State};
use crate::imports::settings::{AvifMode, ImageFormat, ImageSettings};
use yo_media::{ImageHint, Output};

#[derive(Clone, Copy)]
pub(super) struct Picture {
    pixels: u64,
    mode: AvifMode,
    pub(super) amount: u64,
}

impl Picture {
    pub(super) fn new(hint: ImageHint, bytes: u64, settings: &ImageSettings) -> Option<Self> {
        let pixels = hint.pixels?;
        if settings.format != ImageFormat::Avif
            || settings.max_width.is_some()
            || !hint.baseline
            || !(16_000_000..=yo_media::MAX_IMAGE_BYTES / 3).contains(&pixels)
        {
            return None;
        }
        // Color sampling is a property of the import. Never choose it from
        // free RAM, the other jobs in flight, or the administrator's CPU cap.
        let mode = settings.avif_mode.unwrap_or(if settings.quality.is_some() {
            AvifMode::Detail
        } else {
            AvifMode::Efficient
        });
        // Measured 102 MP RGB8 peaks: ~1.1 GiB (4:2:0) / ~2.2 GiB (4:4:4).
        // Reserve input copies plus headroom. High-quality streams can retain
        // more bitstream data through verification.
        let per_pixel = match mode {
            AvifMode::Efficient => 13,
            AvifMode::Detail => 24,
        } + if settings.quality.is_some_and(|q| q > 85) {
            4
        } else {
            0
        };
        let amount = 128 + bytes.div_ceil(1 << 19) + (pixels * per_pixel).div_ceil(1 << 20);
        Some(Self {
            pixels,
            mode,
            amount,
        })
    }
}

#[derive(Clone, Copy)]
pub(super) struct Plan {
    pub(super) pixels: u64,
    pub(super) threads: usize,
    mode: AvifMode,
}

impl Plan {
    pub(super) fn output(self) -> Output {
        match self.mode {
            AvifMode::Efficient => Output::CompactAvif(self.threads),
            AvifMode::Detail => Output::DetailAvif(self.threads),
        }
    }
}

impl State {
    pub(super) fn acquire_avif(&mut self, picture: Picture, available: u64) -> Option<Allocation> {
        // Never clip a known codec footprint. The shared ledger also accounts
        // for thumbnails, videos and codecs still running after cancellation.
        if picture.amount > available {
            return None;
        }
        // On small machines retain the previous single-job safety margin.
        let exclusive = picture.amount > self.budget() / 2;
        if exclusive && self.holders != 0 {
            return None;
        }
        let capacity = self.capacity();
        let free = capacity.saturating_sub(self.avif_threads);
        if free == 0 {
            return None;
        }
        let concurrent =
            (self.budget() / picture.amount).min((capacity / 2).max(1) as u64) as usize;
        let threads = capacity.div_ceil(concurrent).min(3).min(free);
        let mut allocation = self.acquire(Cost::fixed(picture.amount))?;
        self.exclusive |= exclusive;
        self.avif_threads += threads;
        allocation.avif = Some(Plan {
            pixels: picture.pixels,
            mode: picture.mode,
            threads,
        });
        Some(allocation)
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Memory, Performance, Resources};
    use super::*;
    use futures_util::FutureExt;

    fn source() -> ImageHint {
        ImageHint {
            pixels: Some(8736 * 11648),
            baseline: true,
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn large_images_share_threads_and_release_on_last_drop() {
        let r = Resources::new(
            8,
            Memory {
                host: Some(15962),
                free: Some(12000),
                ..Default::default()
            },
        );
        let mut settings = ImageSettings {
            format: ImageFormat::Avif,
            ..Default::default()
        };
        for mode in [
            Performance::Fast,
            Performance::Eco,
            Performance::Balanced,
            Performance::Auto,
        ] {
            r.configure(mode, 8);
            let p = r
                .reserve_picture(source(), 32 << 20, &settings, None)
                .await
                .unwrap();
            assert!(matches!(p.avif_output(), Some(Output::CompactAvif(_))));
        }
        r.configure(Performance::Custom, 8);
        for (quality, threads) in [(None, vec![2, 2, 2, 2]), (Some(80), vec![3, 3, 2])] {
            settings.quality = quality;
            let mut held = vec![];
            let reserve = || r.reserve_picture(source(), 32 << 20, &settings, None);
            for expected in threads {
                let p = reserve().now_or_never().unwrap().unwrap();
                match (quality, p.avif_output()) {
                    (None, Some(Output::CompactAvif(n)))
                    | (Some(_), Some(Output::DetailAvif(n))) => assert_eq!(n, expected),
                    _ => panic!("wrong color mode"),
                }
                held.push(p);
            }
            let detached = held.pop().unwrap();
            let worker = detached.clone();
            drop(detached);
            assert!(reserve().now_or_never().is_none());
            drop(worker);
            assert!(reserve().now_or_never().unwrap().is_ok());
            drop(held);
            let state = r.ledger.state.lock().unwrap();
            assert_eq!((state.avif_threads, state.used, state.holders), (0, 0, 0));
        }
    }

    #[test]
    fn explicit_mode_and_quality_charge_only_for_eligible_sources() {
        let mut s = ImageSettings {
            format: ImageFormat::Avif,
            avif_mode: Some(AvifMode::Detail),
            ..Default::default()
        };
        let plan = |settings: &ImageSettings| Picture::new(source(), 32 << 20, settings).unwrap();
        let detail = plan(&s);
        assert_eq!(detail.mode, AvifMode::Detail);
        s.quality = Some(100);
        assert!(plan(&s).amount > detail.amount);
        s.avif_mode = Some(AvifMode::Efficient);
        assert_eq!(plan(&s).mode, AvifMode::Efficient);
        assert!(plan(&s).amount < detail.amount);
        for hint in [
            ImageHint {
                baseline: false,
                ..source()
            },
            ImageHint {
                pixels: Some(15_999_999),
                ..source()
            },
        ] {
            assert!(Picture::new(hint, 1, &s).is_none());
        }
        s.max_width = Some(1920);
        assert!(Picture::new(source(), 1, &s).is_none());
    }
}
