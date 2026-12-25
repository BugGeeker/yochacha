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
    pub resized: bool,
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
    CompactAvif(usize),
    DetailAvif(usize),
    Webp,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PictureStage {
    Decoding,
    Previews,
    Encoding,
    Verifying,
}

fn preview_webp(
    img: &DynamicImage,
    bound: u32,
    quality: f32,
    profile: Option<&[u8]>,
    verify: impl FnOnce(),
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
    verify();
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

pub(crate) const MAX_IMAGE_SIDE: u32 = 16384;
pub const MAX_IMAGE_BYTES: u64 = 512 << 20;

fn image_failure(error: image::ImageError) -> Failure {
    match error {
        image::ImageError::Limits(_) => Failure::ImageTooLarge,
        error => Failure::Image(error),
    }
}

// Find an SOS marker whose segment length and component count are plausible.
fn find_sos(input: &[u8], from: usize) -> Option<usize> {
    let mut pos = from;
    while pos + 1 < input.len() {
        if input[pos] == 0xFF && input[pos + 1] == 0xDA && pos + 4 < input.len() {
            let length = usize::from(u16::from_be_bytes([input[pos + 2], input[pos + 3]]));
            let components = usize::from(input[pos + 4]);
            if (1..=4).contains(&components)
                && length == 6 + 2 * components
                && pos + 2 + length <= input.len()
            {
                return Some(pos);
            }
        }
        pos += 1;
    }
    None
}

fn drop_range(input: &[u8], out: &mut Option<Vec<u8>>, kept: &mut usize, from: usize, to: usize) {
    let out = out.get_or_insert_with(|| Vec::with_capacity(input.len()));
    out.extend_from_slice(&input[*kept..from]);
    *kept = to;
}

// Some JPEGs carry an invalid marker (notably 0xFF00 with a length) before
// SOS. zune-jpeg treats 0x00 after 0xFF as byte stuffing and loses the marker
// boundary; ffmpeg tolerates the same files. Drop only the malformed segment.
fn repair_jpeg(input: &[u8]) -> Cow<'_, [u8]> {
    if !input.starts_with(&[0xFF, 0xD8]) {
        return Cow::Borrowed(input);
    }
    let mut out = None;
    let mut kept = 0usize;
    let mut pos = 2usize;
    loop {
        if pos >= input.len() {
            break;
        }
        if input[pos] != 0xFF {
            let Some(sos) = find_sos(input, pos) else {
                break;
            };
            drop_range(input, &mut out, &mut kept, pos, sos);
            pos = sos;
            continue;
        }
        let start = pos;
        while pos < input.len() && input[pos] == 0xFF {
            pos += 1;
        }
        if pos >= input.len() {
            break;
        }
        let marker = input[pos];
        pos += 1;
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        if (0xD0..=0xD7).contains(&marker) {
            // Restart markers are only valid inside entropy-coded scan data.
            drop_range(input, &mut out, &mut kept, start, pos);
            continue;
        }
        if marker == 0xD8 {
            break;
        }
        if pos + 2 > input.len() {
            break;
        }
        let length = usize::from(u16::from_be_bytes([input[pos], input[pos + 1]]));
        let Some(end) = pos.checked_add(length) else {
            break;
        };
        let valid = length >= 2 && end <= input.len();
        if marker == 0x00 {
            if valid && (end == input.len() || input[end] == 0xFF) {
                drop_range(input, &mut out, &mut kept, start, end);
                pos = end;
                continue;
            }
            let Some(sos) = find_sos(input, pos) else {
                break;
            };
            drop_range(input, &mut out, &mut kept, start, sos);
            pos = sos;
            continue;
        }
        if !valid {
            let Some(sos) = find_sos(input, start) else {
                break;
            };
            drop_range(input, &mut out, &mut kept, start, sos);
            pos = sos;
            continue;
        }
        pos = end;
    }
    match out {
        Some(mut bytes) => {
            bytes.extend_from_slice(&input[kept..]);
            Cow::Owned(bytes)
        }
        None => Cow::Borrowed(input),
    }
}

fn decode(input: &[u8]) -> Result<Decoded> {
    // Previews and profile pictures have no large-import reservation.
    decode_limited(input, 192 << 20)
}

fn decode_limited(input: &[u8], budget: u64) -> Result<Decoded> {
    let budget = budget.min(MAX_IMAGE_BYTES);
    let repaired = repair_jpeg(input);
    let input = repaired.as_ref();
    let mut image = ImageReader::new(Cursor::new(input))
        .with_guessed_format()
        .map_err(|_| Failure::Probe)?;
    let format = image.format();
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_SIDE);
    limits.max_image_height = Some(MAX_IMAGE_SIDE);
    limits.max_alloc = Some(budget);
    // Inspect the container, not byte patterns in compressed pixels or comments.
    let (mut decoder, animated): (Box<dyn ImageDecoder + '_>, bool) = match format {
        Some(ImageFormat::Png) => {
            let decoder =
                image::codecs::png::PngDecoder::with_limits(Cursor::new(input), limits.clone())
                    .map_err(image_failure)?;
            let animated = decoder.is_apng().map_err(image_failure)?;
            (Box::new(decoder), animated)
        }
        Some(ImageFormat::WebP) => {
            let decoder =
                image::codecs::webp::WebPDecoder::new(Cursor::new(input)).map_err(image_failure)?;
            let animated = decoder.has_animation();
            (Box::new(decoder), animated)
        }
        _ => {
            image.limits(limits.clone());
            (
                Box::new(image.into_decoder().map_err(image_failure)?),
                format == Some(ImageFormat::Gif),
            )
        }
    };
    decoder.set_limits(limits).map_err(image_failure)?;
    if decoder.total_bytes() > budget {
        return Err(Failure::ImageTooLarge);
    }
    let orientation = decoder.orientation().map_err(image_failure)?;
    let icc = decoder.icc_profile().map_err(image_failure)?;
    let mut img = DynamicImage::from_decoder(decoder).map_err(image_failure)?;
    img.apply_orientation(orientation);
    Ok(Decoded {
        img,
        format,
        icc,
        animated,
    })
}

#[derive(Default, Clone, Copy)]
pub struct ImageHint {
    pub pixels: Option<u64>,
    pub baseline: bool,
    // A coarse JPEG can conceal high-frequency noise behind a small file.
    pub fine_quantization: bool,
}

// Only discount a complete, ordinary 8-bit SOF0 + interleaved SOS prefix.
// Unknown, repaired, progressive and multi-scan inputs retain the full budget.
// This is only a scheduling hint. decode_limited enforces the actual dimensions.
fn baseline_info(header: &[u8]) -> Option<(u64, bool)> {
    let mut rest = header.strip_prefix(&[0xff, 0xd8])?;
    let mut frame = None;
    let mut tables = [None; 4];
    loop {
        let &[0xff, marker, hi, lo, ..] = rest else {
            return None;
        };
        let len = u16::from_be_bytes([hi, lo]) as usize;
        let body = rest.get(4..len + 2)?;
        rest = &rest[len + 2..];
        match marker {
            0xc0 if frame.is_none() && body.len() == 15 && body[0] == 8 && body[5] == 3 => {
                let h = u16::from_be_bytes([body[1], body[2]]);
                let w = u16::from_be_bytes([body[3], body[4]]);
                if w == 0
                    || h == 0
                    || !matches!(body[7], 0x11 | 0x21 | 0x22)
                    || body[10] != 0x11
                    || body[13] != 0x11
                {
                    return None;
                }
                let ids = [body[6], body[9], body[12]];
                if ids[0] == ids[1] || ids[1] == ids[2] || ids[0] == ids[2] {
                    return None;
                }
                frame = Some((
                    u64::from(w) * u64::from(h),
                    ids,
                    [body[8], body[11], body[14]],
                ));
            }
            0xda if body.len() == 10 && body[0] == 3 && body[7..] == [0, 63, 0] => {
                let (area, ids, selectors) = frame?;
                let fine = selectors
                    .iter()
                    .all(|&id| tables.get(usize::from(id)) == Some(&Some(true)));
                return (ids == [body[1], body[3], body[5]]).then_some((area, fine));
            }
            0xdb => {
                // Each baseline DQT entry has an 8-bit table ID followed by
                // 64 coefficients. No discount for invalid or redefined tables.
                if body.is_empty() || !body.len().is_multiple_of(65) {
                    return None;
                }
                for entry in body.chunks_exact(65) {
                    let table = tables.get_mut(usize::from(entry[0]))?;
                    if table.is_some() || entry[1..].contains(&0) {
                        return None;
                    }
                    *table = Some(entry[1..].iter().all(|&step| step <= 16));
                }
            }
            0xc4 | 0xdd | 0xe0..=0xef | 0xfe => (),
            _ => return None,
        }
    }
}
pub fn image_hint(header: &[u8]) -> ImageHint {
    let pixels = image_pixels(header);
    let baseline = baseline_info(header).filter(|(area, _)| Some(*area) == pixels);
    ImageHint {
        pixels,
        baseline: baseline.is_some(),
        fine_quantization: baseline.is_some_and(|(_, fine)| fine),
    }
}

/// A partial header is enough for common formats. Missing dimensions cause
/// the scheduler to reserve its entire memory budget before decoding.
pub fn image_pixels(header: &[u8]) -> Option<u64> {
    let repaired = repair_jpeg(header);
    let mut reader = ImageReader::new(Cursor::new(repaired.as_ref()))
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
            let bytes = preview_webp(&decoded.img, size, q, None, || {})?;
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
    thumbnail_with_budget(input, 192 << 20)
}

pub fn thumbnail_with_budget(input: &[u8], budget: u64) -> Result<(i64, i64, Vec<u8>)> {
    let Decoded { img, icc, .. } = decode_limited(input, budget)?;
    let profile = icc.as_deref().filter(|p| classify(p) == Space::Wide);
    Ok((
        img.width() as i64,
        img.height() as i64,
        preview_webp(&img, 640, 82., profile, || {})?,
    ))
}

#[cfg(test)]
fn encode(
    img: &DynamicImage,
    fmt: ImageFormat,
    q: Option<u8>,
    profile: Option<&[u8]>,
    stage: &impl Fn(PictureStage),
) -> Result<(Vec<u8>, &'static str)> {
    encode_with_threads(img, fmt, q, profile, stage, 2)
}

fn encode_with_threads(
    img: &DynamicImage,
    fmt: ImageFormat,
    q: Option<u8>,
    profile: Option<&[u8]>,
    stage: &impl Fn(PictureStage),
    threads: usize,
) -> Result<(Vec<u8>, &'static str)> {
    stage(PictureStage::Encoding);
    let mut bytes = Vec::new();
    let mime = match fmt {
        ImageFormat::Avif => {
            let avif = AvifEncoder::new_with_speed_quality(&mut bytes, 8, q.unwrap_or(80))
                .with_num_threads(Some(threads.clamp(1, 4)));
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
            // preview_webp already decodes the final, ICC-tagged bytes and checks
            // both dimensions. Avoid allocating and decoding a second full frame.
            let encoded = preview_webp(img, u32::MAX, q.unwrap_or(85) as f32, profile, || {
                stage(PictureStage::Verifying)
            })?;
            return Ok((encoded, "image/webp"));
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
    stage(PictureStage::Verifying);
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
    reading_preview_with_budget(input, 192 << 20)
}

pub fn reading_preview_with_budget(input: &[u8], budget: u64) -> Option<Vec<u8>> {
    let decoded = decode_limited(input, budget.min(192 << 20)).ok()?;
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
    picture_with_budget(input, output, max_width, quality, avif_input, 192 << 20)
}

pub fn picture_with_budget(
    input: impl AsRef<[u8]>,
    output: Output,
    max_width: Option<u32>,
    quality: Option<u8>,
    avif_input: bool,
    budget: u64,
) -> Result<Picture> {
    picture_observed(
        input,
        output,
        max_width,
        quality,
        avif_input,
        budget,
        |_| {},
    )
}
pub fn picture_observed(
    input: impl AsRef<[u8]>,
    output: Output,
    max_width: Option<u32>,
    quality: Option<u8>,
    avif_input: bool,
    budget: u64,
    stage: impl Fn(PictureStage),
) -> Result<Picture> {
    stage(PictureStage::Decoding);
    let Decoded {
        img,
        format,
        icc,
        animated,
    } = decode_limited(input.as_ref(), budget)?;
    let bytes = input.as_ref().len();
    drop(input);
    let width = img.width() as i64;
    let height = img.height() as i64;
    let limit = max_width.unwrap_or(img.width()).min(img.width()).max(1);
    // Even a preview shared with a recipient must respect the requested width.
    let space = icc.as_deref().map(classify);
    stage(PictureStage::Previews);
    let mut result = Picture {
        resized: false,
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
            || {},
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
        result.fallback = Some("动画或特殊图片格式");
        return Ok(result);
    }
    if img.color().bits_per_pixel() > u16::from(img.color().channel_count()) * 8 {
        result.fallback = Some("图片位深超过 8 位");
        return Ok(result);
    }
    let profile = match space {
        Some(Space::Unknown) => {
            result.fallback = Some("无法识别色彩配置");
            return Ok(result);
        }
        Some(Space::Wide) => icc.as_deref(),
        _ => None,
    };
    if let Output::CompactAvif(threads) = output {
        // Only the scheduler can select this path, for an opaque baseline
        // JPEG. Never drop alpha or allocate a full-size conversion on mismatch.
        if format != Some(ImageFormat::Jpeg) || img.as_rgb8().is_none() || limit != img.width() {
            return Err(Failure::Probe);
        }
        let reading = if profile.is_none() {
            reading_webp(&img, bytes)
        } else {
            None
        };
        stage(PictureStage::Encoding);
        let mut data =
            crate::compact_avif::encode(img.into_rgb8(), quality.unwrap_or(80), threads)?;
        if let Some(icc) = profile {
            crate::iso::attach_icc(&mut data, icc).ok_or(Failure::Verify)?;
        }
        stage(PictureStage::Verifying);
        result.reading =
            reading.filter(|copy| data.len() >= 64 * 1024 && copy.len() * 4 < data.len() * 3);
        result.output = Some((data, "image/avif"));
        return Ok(result);
    }
    let target = match output {
        Output::Original => format.ok_or(Failure::Probe)?,
        Output::Avif | Output::CompactAvif(_) | Output::DetailAvif(_) => ImageFormat::Avif,
        Output::Webp => ImageFormat::WebP,
    };
    let resized = if limit < img.width() {
        img.resize(limit, u32::MAX, image::imageops::FilterType::Lanczos3)
    } else {
        img
    };
    let threads = match output {
        Output::DetailAvif(n) => n,
        _ => 2,
    };
    match encode_with_threads(&resized, target, quality, profile, &stage, threads) {
        Ok(data) => {
            result.width = resized.width() as i64;
            result.height = resized.height() as i64;
            if !avif_input && profile.is_none() {
                stage(PictureStage::Previews);
                result.reading = reading_webp(&resized, data.0.len());
            }
            result.resized = result.width != width || result.height != height;
            result.output = Some(data)
        }
        Err(_) => result.fallback = Some("图片编码失败"),
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compact_avif_keeps_odd_dimensions_profile_and_previews() {
        let profile = moxcms::ColorProfile::new_display_p3().encode().unwrap();
        let src = DynamicImage::new_rgb8(257, 193);
        let (input, _) =
            encode(&src, ImageFormat::Jpeg, Some(88), Some(&profile), &|_| {}).unwrap();
        let result = picture(input, Output::CompactAvif(2), None, Some(80), false).unwrap();
        assert_eq!((result.width, result.height), (257, 193));
        assert!(!result.resized);
        assert!(!result.thumb.is_empty());
        let (data, mime) = result.output.unwrap();
        assert_eq!(mime, "image/avif");
        assert_eq!(crate::iso_media(&data), Some(("image", "image/avif")));
        assert!(data.windows(profile.len()).any(|s| s == profile));
        assert!(picture(png(), Output::CompactAvif(2), None, None, false).is_err());
    }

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
            let (input, _) = encode(&img, ImageFormat::Png, None, Some(&icc), &|_| {}).unwrap();
            if space == Space::Wide {
                let (_, _, thumb) = thumbnail(&input).unwrap();
                assert_eq!(decode(&thumb).unwrap().icc.as_ref(), Some(&icc));
                let (jpg, _) = encode(
                    &DynamicImage::new_rgb8(32, 32),
                    ImageFormat::Jpeg,
                    None,
                    Some(&icc),
                    &|_| {},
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
                    assert_eq!(out.fallback, Some("无法识别色彩配置"));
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
        assert_eq!(out.fallback, Some("图片位深超过 8 位"));
        assert!(out.output.is_none());
    }

    #[test]
    fn avif_profile_preserves_coded_planes() {
        let profile = moxcms::ColorProfile::new_display_p3().encode().unwrap();
        for img in [
            DynamicImage::new_rgb8(16, 16),
            DynamicImage::new_rgba8(16, 16),
        ] {
            let (mut data, _) = encode(&img, ImageFormat::Avif, None, None, &|_| {}).unwrap();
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

    #[test]
    fn only_complete_baseline_headers_get_discount() {
        let img = DynamicImage::new_rgb8(128, 96);
        let mut buf = Cursor::new(Vec::new());
        img.write_to(&mut buf, ImageFormat::Jpeg).unwrap();
        let mut jpg = buf.into_inner();
        assert!(image_hint(&jpg).baseline);
        assert_eq!(image_hint(&jpg).pixels, Some(128 * 96));
        assert!(!image_hint(&png()).baseline);
        let marker = jpg.windows(2).position(|w| w == [255, 192]).unwrap();
        let scan = find_sos(&jpg, marker + 19).unwrap();
        let mut inconsistent = jpg.clone();
        inconsistent[scan + 5] = inconsistent[scan + 7];
        assert!(!image_hint(&inconsistent).baseline);
        inconsistent[marker + 10] = inconsistent[marker + 13];
        assert!(!image_hint(&inconsistent).baseline);
        assert!(!image_hint(&jpg[..marker + 19]).baseline);
        jpg[marker + 1] = 194;
        assert!(!image_hint(&jpg).baseline);
        jpg[marker + 1] = 192;
        jpg[marker + 4] = 12;
        assert!(!image_hint(&jpg).baseline);
        assert!(!image_hint(&[255, 216, 255, 224, 0, 1]).baseline);
    }
    #[test]
    fn fast_webp_requires_fine_tables_for_all_components() {
        let mut jpg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpg, 98)
            .encode_image(&DynamicImage::new_rgb8(128, 96))
            .unwrap();
        assert!(image_hint(&jpg).fine_quantization);
        let q = jpg.windows(2).position(|w| w == [255, 219]).unwrap();
        let mut coarse = jpg.clone();
        coarse[q + 5] = 16;
        assert!(image_hint(&coarse).fine_quantization);
        coarse[q + 5] = 17;
        assert!(image_hint(&coarse).baseline);
        assert!(!image_hint(&coarse).fine_quantization);
        coarse[q + 5] = 0;
        assert!(!image_hint(&coarse).baseline);
        let len = usize::from(u16::from_be_bytes([jpg[q + 2], jpg[q + 3]]));
        let mut duplicate = jpg.clone();
        duplicate.splice(q..q, jpg[q..q + 2 + len].iter().copied());
        assert!(!image_hint(&duplicate).baseline);
        let mut invalid = jpg.clone();
        invalid[q + 4] = 0x10;
        assert!(!image_hint(&invalid).baseline);
        let marker = jpg.windows(2).position(|w| w == [255, 192]).unwrap();
        jpg[marker + 12] = 3;
        assert!(!image_hint(&jpg).fine_quantization);
    }
    #[test]
    fn observed_webp_preserves_quality_and_verifies_once() {
        let stages = std::cell::RefCell::new(Vec::new());
        let result = picture_observed(png(), Output::Webp, None, None, false, 192 << 20, |s| {
            stages.borrow_mut().push(s)
        })
        .unwrap();
        use PictureStage::*;
        assert_eq!(
            *stages.borrow(),
            [Decoding, Previews, Encoding, Verifying, Previews]
        );
        let bytes = result.output.unwrap().0;
        let expected = preview_webp(
            &DynamicImage::new_rgba8(80, 120),
            u32::MAX,
            85.,
            None,
            || {},
        )
        .unwrap();
        assert_eq!(bytes, expected);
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
        let mut buf = Cursor::new(Vec::new());
        photo.write_to(&mut buf, ImageFormat::Jpeg).unwrap();
        let mut jpeg = buf.into_inner();
        jpeg.resize(100_000, 0);
        assert!(reading_preview_with_budget(&jpeg, 1 << 20).is_none());
        assert!(reading_preview_with_budget(&jpeg, 4 << 20).is_some());
    }

    #[test]
    fn truncated_scan_headers_and_low_memory_are_recoverable() {
        let header = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0];
        for n in 0..header.len() {
            assert_eq!(find_sos(&header[..n], 0), None);
        }
        assert_eq!(find_sos(&header, 0), Some(0));
        assert!(matches!(
            decode_limited(&png(), 32),
            Err(Failure::ImageTooLarge)
        ));
        assert!(decode(&png()).is_ok());
    }

    #[test]
    fn repairs_malformed_jpeg_segment() {
        let mut jpeg = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(32, 32)
            .write_to(&mut jpeg, ImageFormat::Jpeg)
            .unwrap();
        let jpeg = jpeg.into_inner();
        let sos = jpeg.windows(2).position(|w| w == [0xFF, 0xDA]).unwrap();
        let body = [0xFF, 0xD0, 0x12, 0x34, 0x56];
        let mut junk = vec![0xFF, 0x00];
        junk.extend_from_slice(&(body.len() as u16 + 2).to_be_bytes());
        junk.extend_from_slice(&body);
        let mut broken = jpeg[..sos].to_vec();
        broken.extend_from_slice(&junk);
        broken.extend_from_slice(&jpeg[sos..]);
        let repaired = repair_jpeg(&broken);
        assert!(matches!(repaired, Cow::Owned(_)));
        assert_eq!(repaired.as_ref(), jpeg.as_slice());
        let decoded = decode(&broken).unwrap();
        assert_eq!((decoded.img.width(), decoded.img.height()), (32, 32));
        assert!(matches!(repair_jpeg(&jpeg), Cow::Borrowed(_)));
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
