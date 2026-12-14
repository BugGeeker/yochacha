use crate::{Failure, Result};
use image::{
    DynamicImage, ImageDecoder, ImageEncoder, ImageFormat, ImageReader, codecs::avif::AvifEncoder,
};
use std::io::Cursor;
pub struct Picture {
    pub width: i64,
    pub height: i64,
    pub thumb: Vec<u8>,
    pub reading: Option<Vec<u8>>,
    pub display: Option<(Vec<u8>, &'static str)>,
    pub simple: bool,
}
pub const LARGE_JPEG: u64 = 512 * 1024;

// 浏览副本独立于全分辨率替代品，绝不参与原件回收。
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
        webp::Encoder::from_rgba(&img.to_rgba8(), w, h).encode_simple(false, quality)
    } else {
        webp::Encoder::from_rgb(&img.to_rgb8(), w, h).encode_simple(false, quality)
    }
    .map_err(|_| Failure::Encode)?;
    let encoded = if let Some(icc) = profile.filter(|icc| !icc.is_empty() && !alpha) {
        // RGB JPEG 的色彩配置随图像传给浏览器。仅向本地编码的单帧 VP8 添加 ICCP。
        if bytes.get(12..16) != Some(b"VP8 ") {
            return Err(Failure::Verify);
        }
        let mut out = b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\x20\0\0\0".to_vec();
        out.extend_from_slice(&(w - 1).to_le_bytes()[..3]);
        out.extend_from_slice(&(h - 1).to_le_bytes()[..3]);
        out.extend_from_slice(b"ICCP");
        out.extend_from_slice(&(icc.len() as u32).to_le_bytes());
        out.extend_from_slice(icc);
        if icc.len() % 2 == 1 {
            out.push(0);
        }
        out.extend_from_slice(&bytes[12..]);
        let len = (out.len() - 8) as u32;
        out[4..8].copy_from_slice(&len.to_le_bytes());
        out
    } else {
        bytes.to_vec()
    };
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
}

fn decode(input: &[u8]) -> Result<Decoded> {
    let mut image = ImageReader::new(Cursor::new(input)).with_guessed_format()?;
    let format = image.format();
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    limits.max_alloc = Some(256 << 20);
    image.limits(limits);
    let mut decoder = image.into_decoder()?;
    if decoder.total_bytes() > 192 << 20 {
        return Err(Failure::Probe);
    }
    let orientation = decoder.orientation()?;
    let jpeg = format == Some(ImageFormat::Jpeg);
    let icc = if jpeg { decoder.icc_profile()? } else { None };
    let mut img = DynamicImage::from_decoder(decoder)?;
    img.apply_orientation(orientation);
    Ok(Decoded { img, format, icc })
}

pub fn thumbnail(input: &[u8]) -> Result<(i64, i64, Vec<u8>)> {
    let img = decode(input)?.img;
    Ok((
        img.width() as i64,
        img.height() as i64,
        preview_webp(&img, 640, 82., None)?,
    ))
}

pub fn picture(input: Vec<u8>, optimize: bool) -> Result<Picture> {
    let Decoded { img, format, icc } = decode(&input)?;
    let jpeg = format == Some(ImageFormat::Jpeg);
    let width = img.width() as i64;
    let height = img.height() as i64;
    let thumb = preview_webp(&img, 640, 82., None)?;
    let simple = matches!(
        format,
        Some(ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP)
    ) && !input
        .windows(4)
        .any(|w| matches!(w, b"acTL" | b"ANIM" | b"iCCP" | b"ICCP"))
        && !input.windows(11).any(|w| w == b"ICC_PROFILE")
        && img.color().bytes_per_pixel() <= 4;
    let mut avif = Vec::new();
    let display = if !optimize || !simple {
        None
    } else if img.color().has_alpha() {
        let mut webp = Cursor::new(Vec::new());
        img.write_to(&mut webp, ImageFormat::WebP)?;
        let round = image::load_from_memory(webp.get_ref())?;
        if round.to_rgba8() != img.to_rgba8() {
            return Err(Failure::Verify);
        }
        Some((webp.into_inner(), "image/webp"))
    } else {
        let buffer = img.to_rgb8();
        AvifEncoder::new_with_speed_quality(&mut avif, 8, 86)
            .with_num_threads(Some(2))
            .write_image(
                buffer.as_raw(),
                width as u32,
                height as u32,
                image::ExtendedColorType::Rgb8,
            )?;
        Some((avif, "image/avif"))
    };
    // 完整 AVIF 可替代时优先使用它。需要保留 JPEG 时另外生成高质量 WebP。
    let reading = if jpeg
        && display
            .as_ref()
            .is_none_or(|(data, _)| data.len() >= input.len())
    {
        let data = preview_webp(&img, 4096, 90., icc.as_deref())?;
        (input.len() as u64 >= LARGE_JPEG || data.len() < input.len()).then_some(data)
    } else {
        None
    };
    Ok(Picture {
        width,
        height,
        thumb,
        reading,
        display,
        simple,
    })
}
#[test]
fn reading_preserves_profile_without_replacing_source() {
    let mut input = Vec::new();
    let profile = vec![1; 137];
    let mut enc = image::codecs::jpeg::JpegEncoder::new(&mut input);
    enc.set_icc_profile(profile.clone()).unwrap();
    enc.write_image(
        &[160; 120 * 60 * 3],
        120,
        60,
        image::ExtendedColorType::Rgb8,
    )
    .unwrap();
    input.resize(LARGE_JPEG as usize, 0);
    let rendered = picture(input, true).unwrap();
    assert!(rendered.display.is_none());
    let mut decoder =
        image::codecs::webp::WebPDecoder::new(Cursor::new(rendered.reading.unwrap())).unwrap();
    assert_eq!(decoder.dimensions(), (120, 60));
    assert_eq!(decoder.icc_profile().unwrap(), Some(profile));
}
