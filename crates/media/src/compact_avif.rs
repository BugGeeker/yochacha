use crate::{Failure, Result};
use image::RgbImage;
use rav1e::prelude::*;

// Use the same 8-bit quality scale as ravif. A single still needs no
// lookahead. Limit the number of simultaneous tiles to bound scratch space.
pub(crate) fn encode(img: RgbImage, quality: u8) -> Result<Vec<u8>> {
    let (w, h) = img.dimensions();
    let q = f32::from(quality) / 100.;
    let quantizer = (255.0
        * if q >= 0.82 {
            (1. - q) * 2.6
        } else if q > 0.25 {
            0.875 - 0.5 * q
        } else {
            1. - q
        })
    .round() as u8;
    let mut enc = EncoderConfig::with_speed_preset(10);
    enc.width = w as usize;
    enc.height = h as usize;
    enc.still_picture = true;
    enc.bit_depth = 8;
    enc.chroma_sampling = ChromaSampling::Cs420;
    enc.pixel_range = PixelRange::Full;
    enc.color_description = Some(ColorDescription {
        transfer_characteristics: TransferCharacteristics::SRGB,
        color_primaries: ColorPrimaries::BT709,
        matrix_coefficients: MatrixCoefficients::BT601,
    });
    enc.quantizer = quantizer.into();
    enc.min_quantizer = quantizer;
    enc.tiles = 8;
    enc.speed_settings.cdef = false;
    enc.speed_settings.lrf = false;
    let mut ctx: Context<u8> = Config::new()
        .with_encoder_config(enc)
        .with_threads(
            std::thread::available_parallelism()
                .map_or(1, usize::from)
                .min(3),
        )
        .new_context()
        .map_err(|_| Failure::Encode)?;
    let mut frame = ctx.new_frame();
    fill(&mut frame, &img);
    drop(img);
    ctx.send_frame(frame).map_err(|_| Failure::Encode)?;
    ctx.flush();
    let packet = ctx.receive_packet().map_err(|_| Failure::Encode)?;
    if packet.frame_type != FrameType::KEY || packet.data.is_empty() {
        return Err(Failure::Encode);
    }
    Ok(avif_serialize::Aviffy::new()
        .set_seq_profile(0)
        .set_chroma_subsampling((true, true))
        .set_full_color_range(true)
        .set_color_primaries(avif_serialize::constants::ColorPrimaries::Bt709)
        .set_transfer_characteristics(avif_serialize::constants::TransferCharacteristics::Srgb)
        .set_matrix_coefficients(avif_serialize::constants::MatrixCoefficients::Bt601)
        .to_vec(&packet.data, None, w, h, 8))
}

// Full-range BT.601, Q16. Average chroma over the actual 2x2 footprint
// (including partial edge blocks) directly into rav1e's padded planes.
fn fill(frame: &mut Frame<u8>, img: &RgbImage) {
    let (w, h) = (img.width() as usize, img.height() as usize);
    let [y, u, v] = &mut frame.planes;
    let (ys, us, vs) = (y.cfg.stride, u.cfg.stride, v.cfg.stride);
    let (y, u, v) = (
        y.data_origin_mut(),
        u.data_origin_mut(),
        v.data_origin_mut(),
    );
    let data = img.as_raw();
    for row in (0..h).step_by(2) {
        for col in (0..w).step_by(2) {
            let (mut cb, mut cr, mut count) = (0, 0, 0);
            for j in row..(row + 2).min(h) {
                for i in col..(col + 2).min(w) {
                    let off = (j * w + i) * 3;
                    let (r, g, b) = (data[off] as i32, data[off + 1] as i32, data[off + 2] as i32);
                    y[j * ys + i] = ((19595 * r + 38470 * g + 7471 * b + 32768) >> 16) as u8;
                    cb += -11059 * r - 21709 * g + 32768 * b;
                    cr += 32768 * r - 27439 * g - 5329 * b;
                    count += 1;
                }
            }
            let chroma = |v: i32| (128 + ((v / count + 32768) >> 16)).clamp(0, 255) as u8;
            u[row / 2 * us + col / 2] = chroma(cb);
            v[row / 2 * vs + col / 2] = chroma(cr);
        }
    }
}
