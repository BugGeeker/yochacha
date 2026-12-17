use crate::{
    Failure, Result,
    color::{Space, classify},
};
use image::{
    DynamicImage, ImageDecoder, ImageEncoder, ImageFormat, ImageReader, codecs::avif::AvifEncoder,
};
use std::borrow::Cow;
use std::io::Cursor;

// JPEG and most PNG decoders already produced the format the encoders need.
fn rgb(img: &DynamicImage) -> Cow<'_, [u8]> {
    match img.as_rgb8() {
        Some(buffer) => Cow::Borrowed(buffer.as_raw()),
        None => Cow::Owned(img.to_rgb8().into_raw()),
    }
}

fn rgba(img: &DynamicImage) -> Cow<'_, [u8]> {
    match img.as_rgba8() {
        Some(buffer) => Cow::Borrowed(buffer.as_raw()),
        None => Cow::Owned(img.to_rgba8().into_raw()),
    }
}

pub struct Picture {
    pub width: i64,
    pub height: i64,
    pub thumb: Vec<u8>,
    pub reading: Option<Vec<u8>>,
    pub output: Option<(Vec<u8>, &'static str)>,
    pub fallback: Option<&'static str>,
}
#[derive(Clone, Copy, PartialEq)]
pub enum Output {
    Original,
    Avif,
    Webp,
}

fn preview_webp(
    img: &DynamicImage,
    bound: u32,
    quality: f32,
    profile: Option<&[u8]>,
) -> Result<Vec<u8>> {
    let reduced;
    let img = if img.width().max(img.height()) > bound {
        reduced = img.thumbnail(bound, bound);
        &reduced
    } else {
        img
    };
    let (w, h) = (img.width(), img.height());
    let alpha = img.color().has_alpha();
    let bytes = if alpha {
        webp::Encoder::from_rgba(&rgba(img), w, h).encode_simple(false, quality)
    } else {
        webp::Encoder::from_rgb(&rgb(img), w, h).encode_simple(false, quality)
    }
    .map_err(|_| Failure::Encode)?;
    let encoded = if let Some(icc) = profile.filter(|icc| !icc.is_empty()) {
        // libwebp already writes VP8X for transparent images.
        let (mut out, offset) = match bytes.get(12..16) {
            Some(b"VP8 ") => {
                let mut header = b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\x20\0\0\0".to_vec();
                header.extend_from_slice(&(w - 1).to_le_bytes()[..3]);
                header.extend_from_slice(&(h - 1).to_le_bytes()[..3]);
                (header, 12)
            }
            Some(b"VP8X") if bytes.len() >= 30 => {
                let mut header = bytes[..30].to_vec();
                header[20] |= 0x20;
                (header, 30)
            }
            _ => return Err(Failure::Verify),
        };
        out.extend_from_slice(b"ICCP");
        out.extend_from_slice(&(icc.len() as u32).to_le_bytes());
        out.extend_from_slice(icc);
        if icc.len() % 2 == 1 {
            out.push(0);
        }
        out.extend_from_slice(&bytes[offset..]);
        let len = (out.len() - 8) as u32;
        out[4..8].copy_from_slice(&len.to_le_bytes());
        out
    } else {
        bytes.to_vec()
    };
    drop(bytes);
    let check = image::load_from_memory_with_format(&encoded, ImageFormat::WebP)?;
    if (check.width(), check.height()) != (w, h) {
        return Err(Failure::Verify);
    }
    Ok(encoded)
}
struct Decoded {
    img: DynamicImage,
    format: Option<ImageFormat>,
    icc: Option<Vec<u8>>,
    animated: bool,
}

fn decode(input: &[u8]) -> Result<Decoded> {
    let mut image = ImageReader::new(Cursor::new(input)).with_guessed_format()?;
    let format = image.format();
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    limits.max_alloc = Some(256 << 20);
    // Inspect the container, not byte patterns in compressed pixels or comments.
    let (mut decoder, animated): (Box<dyn ImageDecoder + '_>, bool) = match format {
        Some(ImageFormat::Png) => {
            let decoder =
                image::codecs::png::PngDecoder::with_limits(Cursor::new(input), limits.clone())?;
            let animated = decoder.is_apng()?;
            (Box::new(decoder), animated)
        }
        Some(ImageFormat::WebP) => {
            let decoder = image::codecs::webp::WebPDecoder::new(Cursor::new(input))?;
            let animated = decoder.has_animation();
            (Box::new(decoder), animated)
        }
        _ => {
            image.limits(limits.clone());
            (
                Box::new(image.into_decoder()?),
                format == Some(ImageFormat::Gif),
            )
        }
    };
    decoder.set_limits(limits)?;
    if decoder.total_bytes() > 192 << 20 {
        return Err(Failure::Probe);
    }
    let orientation = decoder.orientation()?;
    let icc = decoder.icc_profile()?;
    let mut img = DynamicImage::from_decoder(decoder)?;
    img.apply_orientation(orientation);
    Ok(Decoded {
        img,
        format,
        icc,
        animated,
    })
}

/// A partial header is enough for common formats. Missing dimensions cause
/// the scheduler to reserve its entire memory budget before decoding.
pub fn image_pixels(header: &[u8]) -> Option<u64> {
    let mut reader = ImageReader::new(Cursor::new(header))
        .with_guessed_format()
        .ok()?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(16 << 20);
    reader.limits(limits);
    let (w, h) = reader.into_dimensions().ok()?;
    Some(u64::from(w) * u64::from(h))
}

// Keep the uncropped composition so a later edit can move the focal point.
// Never copy source metadata or store the original upload.
pub fn profile_picture(input: &[u8], background: bool) -> Result<(Vec<u8>, Option<Vec<u8>>)> {
    if !matches!(
        image::guess_format(input)?,
        ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP
    ) || !matches!(image_pixels(input), Some(1..=24_000_000))
    {
        return Err(Failure::Probe);
    }
    let decoded = decode(input)?;
    if decoded.animated {
        return Err(Failure::Probe);
    }
    let encode = |bound: u32, max: usize| {
        for (size, q) in [
            (bound, 84.),
            (bound * 3 / 4, 76.),
            (bound / 2, 68.),
            (bound / 3, 60.),
        ] {
            let bytes = preview_webp(&decoded.img, size, q, None)?;
            if bytes.len() <= max {
                return Ok(bytes);
            }
        }
        Err(Failure::Encode)
    };
    if background {
        Ok((encode(1920, 256 << 10)?, Some(encode(640, 48 << 10)?)))
    } else {
        Ok((encode(512, 48 << 10)?, None))
    }
}

pub fn thumbnail(input: &[u8]) -> Result<(i64, i64, Vec<u8>)> {
    let Decoded { img, icc, .. } = decode(input)?;
    let profile = icc.as_deref().filter(|p| classify(p) == Space::Wide);
    Ok((
        img.width() as i64,
        img.height() as i64,
        preview_webp(&img, 640, 82., profile)?,
    ))
}

fn encode(
    img: &DynamicImage,
    fmt: ImageFormat,
    q: Option<u8>,
    profile: Option<&[u8]>,
) -> Result<(Vec<u8>, &'static str)> {
    let mut bytes = Vec::new();
    let mime = match fmt {
        ImageFormat::Avif => {
            let avif = AvifEncoder::new_with_speed_quality(&mut bytes, 8, q.unwrap_or(80))
                .with_num_threads(Some(2));
            if img.color().has_alpha() {
                avif.write_image(
                    &rgba(img),
                    img.width(),
                    img.height(),
                    image::ExtendedColorType::Rgba8,
                )?;
            } else {
                avif.write_image(
                    &rgb(img),
                    img.width(),
                    img.height(),
                    image::ExtendedColorType::Rgb8,
                )?;
            }
            if let Some(p) = profile {
                crate::iso::attach_icc(&mut bytes, p).ok_or(Failure::Verify)?;
            }
            "image/avif"
        }
        ImageFormat::WebP => {
            bytes = preview_webp(img, u32::MAX, q.unwrap_or(85) as f32, profile)?;
            "image/webp"
        }
        ImageFormat::Jpeg => {
            let mut encoder =
                image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, q.unwrap_or(95));
            if let Some(p) = profile {
                encoder
                    .set_icc_profile(p.to_vec())
                    .map_err(|_| Failure::Encode)?;
            }
            encoder.encode_image(img)?;
            "image/jpeg"
        }
        ImageFormat::Png => {
            use image::codecs::png::{CompressionType, FilterType, PngEncoder};
            let compression = match q.unwrap_or(80) {
                1..=50 => CompressionType::Best,
                51..=85 => CompressionType::Default,
                _ => CompressionType::Fast,
            };
            let mut encoder =
                PngEncoder::new_with_quality(&mut bytes, compression, FilterType::Adaptive);
            if let Some(p) = profile {
                encoder
                    .set_icc_profile(p.to_vec())
                    .map_err(|_| Failure::Encode)?;
            }
            encoder.write_image(
                img.as_bytes(),
                img.width(),
                img.height(),
                img.color().into(),
            )?;
            "image/png"
        }
        _ => return Err(Failure::Encode),
    };
    if fmt != ImageFormat::Avif {
        let check = image::load_from_memory_with_format(&bytes, fmt)?;
        if check.width() != img.width() || check.height() != img.height() {
            return Err(Failure::Verify);
        }
    }
    Ok((bytes, mime))
}

// A single optional width avoids a pyramid of near-identical files. Keep
// very tall pages, animation, wide-gamut and high-bit-depth images intact.
fn reading_webp(img: &DynamicImage, bytes: usize) -> Option<Vec<u8>> {
    if img.width() < 1280 || img.height() > img.width() * 4 || bytes < 64 * 1024 {
        return None;
    }
    let scaled = crate::reading::resize(img);
    // Spend less search time only on disposable reading copies. Preserve
    // the resampling kernel, quality, alpha and full decode verification.
    let (w, h) = (scaled.width(), scaled.height());
    let mut settings = webp::WebPConfig::new().ok()?;
    settings.quality = 88.;
    settings.method = 2;
    let encoded = if scaled.color().has_alpha() {
        webp::Encoder::from_rgba(&rgba(&scaled), w, h).encode_advanced(&settings)
    } else {
        webp::Encoder::from_rgb(&rgb(&scaled), w, h).encode_advanced(&settings)
    }
    .ok()?;
    drop(scaled);
    if encoded.len() > 768 * 1024 || encoded.len() * 4 > bytes * 3 {
        return None;
    }
    let checked = image::load_from_memory_with_format(&encoded, ImageFormat::WebP).ok()?;
    ((checked.width(), checked.height()) == (w, h)).then(|| encoded.to_vec())
}

fn ordinary(img: &DynamicImage, space: Option<Space>, animated: bool) -> bool {
    !animated
        && matches!(space, None | Some(Space::Srgb))
        && img.color().bits_per_pixel() == u16::from(img.color().channel_count()) * 8
}

/// Backfill only from a verified, static main file.
pub fn reading_preview(input: &[u8]) -> Option<Vec<u8>> {
    let decoded = decode(input).ok()?;
    if !ordinary(
        &decoded.img,
        decoded.icc.as_deref().map(classify),
        decoded.animated,
    ) {
        return None;
    }
    reading_webp(&decoded.img, input.len())
}

/// AVIF inputs arrive as a full resolution PNG frame from the bounded decoder.
pub fn picture(
    input: Vec<u8>,
    output: Output,
    max_width: Option<u32>,
    quality: Option<u8>,
    avif_input: bool,
) -> Result<Picture> {
    let Decoded {
        img,
        format,
        icc,
        animated,
    } = decode(&input)?;
    let bytes = input.len();
    drop(input);
    let width = img.width() as i64;
    let height = img.height() as i64;
    let limit = max_width.unwrap_or(img.width()).min(img.width()).max(1);
    // Even a preview shared with a recipient must respect the requested width.
    let space = icc.as_deref().map(classify);
    let mut result = Picture {
        width,
        height,
        thumb: preview_webp(
            &img,
            limit.min(640),
            82.,
            icc.as_deref().filter(|p| {
                space == Some(Space::Wide)
                    || (format == Some(ImageFormat::Jpeg) && p.len() <= 1 << 20)
            }),
        )?,
        reading: None,
        output: None,
        fallback: None,
    };
    if output == Output::Original && quality.is_none() && limit == img.width() {
        if !avif_input && ordinary(&img, space, animated) {
            result.reading = reading_webp(&img, bytes);
        }
        return Ok(result);
    }
    let format = if avif_input {
        Some(ImageFormat::Avif)
    } else {
        format
    };
    if animated {
        result.fallback = Some("动画或特殊图片格式，已保留原文件");
        return Ok(result);
    }
    if img.color().bits_per_pixel() > u16::from(img.color().channel_count()) * 8 {
        result.fallback = Some("图片位深超过 8 位，已保留原文件");
        return Ok(result);
    }
    let profile = match space {
        Some(Space::Unknown) => {
            result.fallback = Some("无法识别色彩配置，已保留原文件");
            return Ok(result);
        }
        Some(Space::Wide) => icc.as_deref(),
        _ => None,
    };
    let target = match output {
        Output::Original => format.ok_or(Failure::Probe)?,
        Output::Avif => ImageFormat::Avif,
        Output::Webp => ImageFormat::WebP,
    };
    let resized = if limit < img.width() {
        img.resize(limit, u32::MAX, image::imageops::FilterType::Lanczos3)
    } else {
        img
    };
    match encode(&resized, target, quality, profile) {
        Ok(data) => {
            result.width = resized.width() as i64;
            result.height = resized.height() as i64;
            if !avif_input && profile.is_none() {
                result.reading = reading_webp(&resized, data.0.len());
            }
            result.output = Some(data)
        }
        Err(_) => result.fallback = Some("图片编码失败，已保留原文件"),
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn profile_policy() {
        use moxcms::ColorProfile;
        let img = DynamicImage::new_rgba8(32, 32);
        for (profile, space) in [
            (ColorProfile::new_srgb(), Space::Srgb),
            (ColorProfile::new_adobe_rgb(), Space::Wide),
            (ColorProfile::new_display_p3(), Space::Wide),
            (ColorProfile::new_pro_photo_rgb(), Space::Unknown),
        ] {
            let icc = profile.encode().unwrap();
            assert_eq!(classify(&icc), space);
            let (input, _) = encode(&img, ImageFormat::Png, None, Some(&icc)).unwrap();
            if space == Space::Wide {
                let (_, _, thumb) = thumbnail(&input).unwrap();
                assert_eq!(decode(&thumb).unwrap().icc.as_ref(), Some(&icc));
                let (jpg, _) = encode(
                    &DynamicImage::new_rgb8(32, 32),
                    ImageFormat::Jpeg,
                    None,
                    Some(&icc),
                )
                .unwrap();
                let out = picture(jpg, Output::Original, None, Some(85), false).unwrap();
                assert_eq!(
                    decode(&out.output.unwrap().0).unwrap().icc.as_ref(),
                    Some(&icc)
                );
            }
            for format in [Output::Webp, Output::Original, Output::Avif] {
                let out = picture(input.clone(), format, Some(16), None, false).unwrap();
                if space == Space::Unknown {
                    assert_eq!(out.fallback, Some("无法识别色彩配置，已保留原文件"));
                    assert!(out.output.is_none());
                    continue;
                }
                assert_eq!(out.fallback, None);
                let (data, _) = out.output.unwrap();
                if format == Output::Avif {
                    assert_eq!(
                        data.windows(8).any(|v| v == b"colrprof"),
                        space == Space::Wide
                    );
                    if space == Space::Wide {
                        assert!(data.windows(icc.len()).any(|v| v == icc));
                    }
                } else {
                    let decoded = decode(&data).unwrap();
                    assert_eq!(decoded.img.width(), 16);
                    assert_eq!(decoded.icc.as_ref(), (space == Space::Wide).then_some(&icc));
                }
            }
        }
        let mut buf = Cursor::new(Vec::new());
        DynamicImage::new_rgb16(16, 16)
            .write_to(&mut buf, ImageFormat::Png)
            .unwrap();
        let out = picture(buf.into_inner(), Output::Webp, None, None, false).unwrap();
        assert_eq!(out.fallback, Some("图片位深超过 8 位，已保留原文件"));
        assert!(out.output.is_none());
    }

    #[test]
    fn avif_profile_preserves_coded_planes() {
        let profile = moxcms::ColorProfile::new_display_p3().encode().unwrap();
        for img in [
            DynamicImage::new_rgb8(16, 16),
            DynamicImage::new_rgba8(16, 16),
        ] {
            let (mut data, _) = encode(&img, ImageFormat::Avif, None, None).unwrap();
            let mdat = data.windows(4).position(|v| v == b"mdat").unwrap();
            let media = data[mdat..].to_vec();
            let mut invalid = data.clone();
            let loc = invalid.windows(4).position(|v| v == b"iloc").unwrap();
            invalid[loc + 18] ^= 1;
            assert!(crate::iso::attach_icc(&mut invalid, &profile).is_none());
            crate::iso::attach_icc(&mut data, &profile).unwrap();
            assert!(data.ends_with(&media));
            assert!(!crate::simple_avif(&data));
            assert!(crate::iso::attach_icc(&mut data, &profile).is_none());
        }
    }

    fn png() -> Vec<u8> {
        let mut buf = Cursor::new(Vec::new());
        DynamicImage::new_rgba8(80, 120)
            .write_to(&mut buf, ImageFormat::Png)
            .unwrap();
        buf.into_inner()
    }
    #[test]
    fn opaque_payload_is_not_animation_or_icc_metadata() {
        let mut bytes = png();
        bytes.extend_from_slice(b"acTLiCCP");
        let out = picture(bytes, Output::Webp, None, None, false).unwrap();
        assert!(out.output.is_some());
        assert_eq!(out.fallback, None);
    }
    #[test]
    fn reading_cache_rejects_small_special_and_expensive_images() {
        let photo = DynamicImage::new_rgb8(1280, 800);
        assert!(reading_webp(&photo, 65535).is_none());
        assert!(reading_webp(&DynamicImage::new_rgb8(1279, 300), 100_000).is_none());
        assert!(reading_webp(&DynamicImage::new_rgb8(1280, 5121), 100_000).is_none());
        assert!(!ordinary(&photo, None, true));
        assert!(!ordinary(&photo, Some(Space::Unknown), false));
        assert!(!ordinary(&photo, Some(Space::Wide), false));
        assert!(ordinary(&photo, Some(Space::Srgb), false));
        assert!(!ordinary(&DynamicImage::new_rgb16(1280, 800), None, false));
        let cache = reading_webp(&photo, 100_000).unwrap();
        let image = image::load_from_memory(&cache).unwrap();
        assert_eq!((image.width(), image.height()), (960, 600));
        assert!(reading_preview(b"broken").is_none());
    }

    #[test]
    fn width_only_and_alpha() {
        for width in [None, Some(200)] {
            assert!(
                picture(png(), Output::Original, width, None, false)
                    .unwrap()
                    .output
                    .is_none()
            );
        }
        for fmt in [Output::Original, Output::Webp] {
            let p = picture(png(), fmt, Some(40), Some(80), false).unwrap();
            assert_eq!((p.width, p.height), (40, 60));
            assert!(image::load_from_memory(&p.thumb).unwrap().width() <= 40);
            let (data, mime) = p.output.unwrap();
            assert_eq!(
                mime,
                if fmt == Output::Original {
                    "image/png"
                } else {
                    "image/webp"
                }
            );
            assert_eq!(
                image::load_from_memory(&data)
                    .unwrap()
                    .to_rgba8()
                    .get_pixel(0, 0)[3],
                0
            );
        }
    }
}
