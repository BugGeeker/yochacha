//! FFmpeg 仅可读取进程提供的本机媒体流。临时授权通过继承管道传入。
mod color;
mod compact_avif;
pub mod cover;
mod ffmpeg;
mod iso;
pub use iso::{iso_media, simple_avif};
mod picture;
mod reading;
mod tools;
pub use ffmpeg::{Av1Plan, Info, Source, VideoCheck, VideoEncoder};
pub use picture::{
    ImageHint, MAX_IMAGE_BYTES, Output, Picture, PictureStage, image_hint, image_pixels, picture,
    picture_observed, picture_with_budget, profile_picture, reading_preview,
    reading_preview_with_budget, thumbnail, thumbnail_with_budget,
};
use std::io::Error;
pub use tools::{command, missing_tools};
pub type Result<T> = std::result::Result<T, Failure>;
#[derive(Debug, thiserror::Error)]
pub enum Failure {
    #[error("读写失败或缺少 FFmpeg")]
    Io(#[from] Error),
    #[error("存储空间或写入异常")]
    Storage(#[from] yo_storage::Error),
    #[error("图片不可解码")]
    Image(#[from] image::ImageError),
    #[error("图片尺寸过大，超出处理上限")]
    ImageTooLarge,
    #[error("无法读取媒体信息")]
    Probe,
    #[error("编码失败，请检查 FFmpeg 编码器")]
    Encode,
    #[error("产物验证失败，原件已保留")]
    Verify,
}
