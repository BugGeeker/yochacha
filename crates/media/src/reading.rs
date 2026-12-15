//! Separable Triangle downsampling for opaque 8-bit reading copies. Keep
//! just one row of vertical sums instead of a full floating-point image.
use image::{DynamicImage, RgbImage, imageops::FilterType};

struct Kernel {
    start: usize,
    weights: Vec<f32>,
}

fn kernels(src: u32, dst: u32) -> impl Iterator<Item = Kernel> {
    let scale = src as f32 / dst as f32;
    (0..dst).map(move |out| {
        let center = (out as f32 + 0.5) * scale - 0.5;
        let start = (center - scale).ceil() as usize;
        let end = ((center + scale).floor() as usize).min(src as usize - 1);
        let mut weights: Vec<_> = (start..=end)
            .map(|i| (1.0 - ((i as f32 - center) / scale).abs()).max(0.0))
            .collect();
        let sum = weights.iter().sum::<f32>();
        for w in &mut weights {
            *w /= sum;
        }
        Kernel { start, weights }
    })
}

// Called only for sources at least 1280 pixels wide, bounded by decode().
pub(super) fn resize(img: &DynamicImage) -> DynamicImage {
    let Some(rgb) = img.as_rgb8() else {
        return img.resize(960, u32::MAX, FilterType::Triangle);
    };
    let (w, h) = rgb.dimensions();
    let height = ((h * 960 + w / 2) / w).max(1);
    let mut dst = RgbImage::new(960, height);
    let columns: Vec<_> = kernels(w, 960).collect();
    let stride = w as usize * 3;
    let mut row = vec![0.0f32; stride];
    for (out, vertical) in dst.rows_mut().zip(kernels(h, height)) {
        row.fill(0.);
        for (i, weight) in vertical.weights.into_iter().enumerate() {
            let offset = (vertical.start + i) * stride;
            let input = &rgb.as_raw()[offset..offset + stride];
            for (sum, &sample) in row.iter_mut().zip(input) {
                *sum += weight * f32::from(sample);
            }
        }
        for (pixel, kernel) in out.zip(&columns) {
            let mut sums = [0.0f32; 3];
            let input = row[kernel.start * 3..].chunks_exact(3);
            for (sample, &weight) in input.zip(&kernel.weights) {
                for c in 0..3 {
                    sums[c] += sample[c] * weight;
                }
            }
            pixel.0 = sums.map(|v| (v + 0.5) as u8);
        }
    }
    DynamicImage::ImageRgb8(dst)
}

#[test]
fn rgb_matches_triangle_at_edges_and_fractional_scales() {
    for (w, h) in [(1280, 1), (1281, 97), (2048, 35), (16384, 13), (1323, 1401)] {
        let img = DynamicImage::ImageRgb8(RgbImage::from_fn(w, h, |x, y| {
            image::Rgb([(x * 137) as u8, (y * 97) as u8, (x ^ y) as u8])
        }));
        let expected = img.resize(960, u32::MAX, FilterType::Triangle);
        let actual = resize(&img);
        assert_eq!(actual.height(), expected.height());
        assert_eq!(actual.width(), expected.width());
        assert!(
            actual
                .as_bytes()
                .iter()
                .zip(expected.as_bytes())
                .all(|(&a, &b)| a.abs_diff(b) <= 1)
        );
    }
}
