//! 封面分析只处理方向已校正的小图。指纹和分布仅供本次选图使用。
use image::{DynamicImage, GenericImageView, imageops::FilterType};
use std::collections::HashMap;

pub const VERSION: i64 = 1;
pub const IMPROVEMENT: f32 = 8.0;
const GRID: usize = 16;
const BINS: usize = 12;

#[derive(Clone, Copy, Debug)]
pub struct Analysis {
    pub quality: f32,
    pub focus: [f32; 2],
    pub weak: bool,
    hash: u64,
    profile: [f32; BINS],
}

fn unit(n: f32) -> f32 {
    n.clamp(0., 1.)
}

pub fn from_thumbnail(data: &[u8]) -> super::Result<Analysis> {
    let mut reader =
        image::ImageReader::with_format(std::io::Cursor::new(data), image::ImageFormat::WebP);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(640);
    limits.max_image_height = Some(640);
    limits.max_alloc = Some(16 << 20);
    reader.limits(limits);
    Ok(analyze(&reader.decode()?))
}

pub fn analyze(input: &DynamicImage) -> Analysis {
    let (ow, oh) = input.dimensions();
    let small = if ow.max(oh) > 256 {
        input.thumbnail(256, 256)
    } else {
        input.clone()
    };
    let rgb = small.to_rgba8();
    let (w, h) = (rgb.width() as usize, rgb.height() as usize);
    let mut profile = [0.; BINS];
    let mut y = Vec::with_capacity(w * h);
    let (mut count, mut sum, mut squares, mut extremes, mut chroma) =
        (0f32, 0f32, 0f32, 0f32, 0f32);
    // 忽略紧贴边缘、连续的黑色行列，保持焦点坐标相对于完整画面。
    let dark = |x: usize, y: usize| {
        let [r, g, b, a] = rgb.get_pixel(x as u32, y as u32).0;
        a < 32 || r.max(g).max(b) <= 12
    };
    let row = |&j: &usize| (0..w).all(|i| dark(i, j));
    let col = |&i: &usize| (0..h).all(|j| dark(i, j));
    let top = (0..h).take_while(row).count();
    let bottom = h - (0..h).rev().take_while(row).count();
    let left = (0..w).take_while(col).count();
    let right = w - (0..w).rev().take_while(col).count();
    for (i, px) in rgb.pixels().enumerate() {
        let [r, g, b, a] = px.0.map(f32::from);
        let l = (r * 0.299 + g * 0.587 + b * 0.114).round();
        if a < 32. || !(top..bottom).contains(&(i / w)) || !(left..right).contains(&(i % w)) {
            y.push(-1.);
            continue;
        }
        y.push(l);
        sum += l;
        squares += l * l;
        count += 1.;
        if !(10.0..=245.0).contains(&l) {
            extremes += 1.
        }
        let range = r.max(g).max(b) - r.min(g).min(b);
        chroma += range;
        profile[l as usize / 32] += 0.65;
        let tint = if range < 24. {
            0
        } else if r >= g && r >= b {
            1
        } else if g > b {
            2
        } else {
            3
        };
        profile[8 + tint] += 0.35;
    }
    let n = count.max(1.);
    for value in &mut profile {
        *value /= n;
    }
    let mean = sum / n;
    let contrast = (squares / n - mean * mean).max(0.).sqrt();
    let mut heat = [0f32; GRID * GRID];
    let (mut lap, mut lap_sum) = (0., 0.);
    let mut detail = 0.;
    for row in 1..h.saturating_sub(1) {
        for col in 1..w.saturating_sub(1) {
            let i = row * w + col;
            let l = y[i];
            if l < 0. {
                continue;
            }
            let [a, b, c, d] =
                [y[i - 1], y[i + 1], y[i - w], y[i + w]].map(|v| if v < 0. { l } else { v });
            let delta = 4. * l - a - b - c - d;
            lap += delta * delta;
            lap_sum += delta;
            let edge = ((a - b).abs() + (c - d).abs()).min(160.);
            detail += edge;
            // 限制边缘响应，避免单条黑边或字幕主导取景。
            heat[(row * GRID / h) * GRID + col * GRID / w] += edge + delta.abs().min(48.) * 0.5;
        }
    }
    let [x, y] = if contrast < 4. {
        [0.5, 0.5]
    } else {
        focal_point(&heat)
    };
    let sharp = unit((lap / n - (lap_sum / n).powi(2)).max(0.).sqrt() / 32.);
    let exposure = 1. - unit((extremes / n - 0.12) / 0.88);
    let composition = 0.55 + 0.45 * unit(x.min(1. - x).min(y.min(1. - y)) * 4.);
    let color = 0.55 + 0.45 * unit(chroma / n / 80.);
    let local = unit(detail / n / 18.);
    let weak = count < 16.
        || ow.min(oh) < 32
        || contrast < 4.
        || (extremes / n > 0.96 && local < 0.2)
        || (sharp < 0.07 && local < 0.25);
    let quality = 25. * sharp + 15. * exposure + 20. * composition + 10. * color + 10. * local;
    let tiny = small.resize_exact(9, 8, FilterType::Triangle).to_luma8();
    let mut hash = 0;
    for row in tiny.rows() {
        let mut last = 0;
        for (i, pixel) in row.enumerate() {
            if i > 0 {
                hash = (hash << 1) | u64::from(pixel[0] > last);
            }
            last = pixel[0];
        }
    }
    Analysis {
        quality: if weak { quality * 0.35 } else { quality },
        focus: [x, y],
        weak,
        hash,
        profile,
    }
}

// 聚合高于平均值的局部细节。均匀画面和无细节画面回到中心。
fn focal_point(heat: &[f32; GRID * GRID]) -> [f32; 2] {
    let mean = heat.iter().sum::<f32>() / heat.len() as f32;
    let (mut total, mut x, mut y) = (0., 0., 0.);
    for (i, &v) in heat.iter().enumerate() {
        let weight = (v - mean * 1.15).max(0.).sqrt();
        total += weight;
        x += weight * ((i % GRID) as f32 + 0.5);
        y += weight * ((i / GRID) as f32 + 0.5);
    }
    if total <= 0. {
        return [0.5, 0.5];
    }
    let scale = total * GRID as f32;
    [x / scale, y / scale]
}

pub struct Candidate {
    pub id: String,
    pub image: bool,
    pub dedicated: bool,
    pub analysis: Analysis,
}

pub fn dedicated(name: &str) -> bool {
    let stem = name.rsplit_once('.').map_or(name, |v| v.0);
    stem.split(|c: char| !c.is_alphanumeric()).any(|word| {
        word.eq_ignore_ascii_case("cover") || word.eq_ignore_ascii_case("poster") || word == "封面"
    })
}

fn distance(a: &[f32; BINS], b: &[f32; BINS]) -> f32 {
    a.iter().zip(b).map(|(x, y)| (x - y).abs()).sum::<f32>() * 0.5
}

// 四段指纹中至少一段相同才可能相差不超过三位。每桶限制比较次数。
fn typical(items: &[Candidate]) -> [f32; BINS] {
    let mut groups: HashMap<(usize, u16), Vec<&Analysis>> = HashMap::new();
    let mut mean = [0.; BINS];
    let mut n = 0.;
    for a in items.iter().map(|v| &v.analysis).filter(|a| !a.weak) {
        let keys = [0, 1, 2, 3].map(|i| (i, (a.hash >> (16 * i)) as u16));
        if keys
            .iter()
            .filter_map(|k| groups.get(k))
            .flatten()
            .any(|b| (a.hash ^ b.hash).count_ones() <= 3 && distance(&a.profile, &b.profile) < 0.10)
        {
            continue;
        }
        for key in keys {
            let bucket = groups.entry(key).or_default();
            if bucket.len() < 16 {
                bucket.push(a);
            }
        }
        n += 1.;
        for (v, d) in mean.iter_mut().zip(a.profile) {
            *v += d
        }
    }
    if n > 0. {
        for v in &mut mean {
            *v /= n
        }
    }
    mean
}

/// 输入按原始位置、媒体 ID 排序。同分保留先出现的候选。
pub fn rank<'a>(items: &'a [Candidate], current: Option<&str>) -> Option<&'a Candidate> {
    let center = typical(items);
    let score = |c: &Candidate| {
        let a = c.analysis;
        let bonus = if a.weak {
            0.
        } else {
            f32::from(c.dedicated) * 6. + f32::from(c.image) * 4.
        };
        a.quality + 20. * unit(1. - distance(&a.profile, &center)) + bonus
    };
    let best = items
        .iter()
        .reduce(|a, b| if score(b) > score(a) { b } else { a })?;
    if let Some(old) = items.iter().find(|c| Some(c.id.as_str()) == current)
        && score(best) - score(old) < IMPROVEMENT
    {
        return Some(old);
    }
    Some(best)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};
    fn pattern(side: bool) -> DynamicImage {
        DynamicImage::ImageRgba8(RgbaImage::from_fn(240, 120, |x, y| {
            let bright = (!side || x < 62) && (x / 4 + y / 4) % 2 == 0;
            if bright {
                Rgba([214, 186, 129, 255])
            } else {
                Rgba([29, 41, 66, 255])
            }
        }))
    }
    fn candidate(id: &str, analysis: Analysis, image: bool) -> Candidate {
        Candidate {
            id: id.into(),
            image,
            analysis,
            dedicated: dedicated(id),
        }
    }
    #[test]
    fn quality_and_focus() {
        let black = analyze(&DynamicImage::new_rgb8(128, 128));
        let clear = analyze(&pattern(true));
        assert!(black.weak && !clear.weak && clear.focus[0] < 0.3);
        assert_eq!(black.focus, [0.5, 0.5]);
        assert!(clear.quality > analyze(&pattern(true).blur(6.)).quality + IMPROVEMENT);
        assert!(analyze(&DynamicImage::new_rgba8(1, 1)).weak);
        let items = [
            candidate("cover.png", black, true),
            candidate("a.mp4", clear, false),
        ];
        assert_eq!(rank(&items, Some("cover.png")).unwrap().id, "a.mp4");
    }
    #[test]
    fn stable_ranking() {
        let sample = analyze(&pattern(false));
        assert!(
            dedicated("series-封面.jpg") && dedicated("COVER.jpg") && !dedicated("discover.jpg")
        );
        let mut set = vec![
            candidate("clip", sample, false),
            candidate("a", sample, true),
        ];
        assert_eq!(rank(&set, None).unwrap().id, "a");
        set.push(candidate("poster.jpg", sample, true));
        assert_eq!(rank(&set, None).unwrap().id, "poster.jpg");
        assert_eq!(rank(&set, Some("a")).unwrap().id, "a");
        let before = typical(&set);
        for k in 0..50 {
            set.push(candidate(&k.to_string(), sample, true))
        }
        assert_eq!(before, typical(&set));
        assert!(rank(&[], None).is_none());
    }

    #[test]
    fn quiet_and_letterboxed_images() {
        let inner = pattern(false).grayscale();
        let mono = analyze(&inner);
        assert!(!mono.weak);
        let low = analyze(&inner.adjust_contrast(-32.).brighten(-75));
        assert!(!low.weak);
        let mut wide = DynamicImage::new_rgb8(240, 240);
        image::imageops::overlay(&mut wide, &inner.to_rgba8(), 0, 60);
        let boxed = analyze(&wide);
        assert!((boxed.quality - mono.quality).abs() < IMPROVEMENT);
        let dim = analyze(&DynamicImage::new_rgb8(32, 32));
        let weak = [candidate("1", dim, true), candidate("2", dim, true)];
        assert_eq!(rank(&weak, None).unwrap().id, "1");
        assert_eq!(rank(&weak[1..], None).unwrap().id, "2");
        for (angle, image) in [
            pattern(true),
            pattern(true).rotate90(),
            pattern(true).rotate180(),
            pattern(true).rotate270(),
        ]
        .iter()
        .enumerate()
        {
            let a = analyze(image);
            let axis = a.focus[angle % 2];
            assert!(if angle < 2 { axis < 0.3 } else { axis > 0.7 });
        }
    }
}
