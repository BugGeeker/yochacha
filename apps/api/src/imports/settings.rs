use crate::http::error::{Result, bad};
use crate::state::Tx;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use utoipa::ToSchema;

#[derive(Debug, Default, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Processing {
    pub image: Option<ImageSettings>,
    pub video: Option<VideoSettings>,
}
#[derive(Debug, Default, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ImageSettings {
    pub format: ImageFormat,
    pub max_width: Option<u32>,
    pub quality: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avif_mode: Option<AvifMode>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum AvifMode {
    Efficient,
    Detail,
}
#[derive(Debug, Default, Clone, Copy, Serialize, Deserialize, ToSchema, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ImageFormat {
    #[default]
    Original,
    Avif,
    Webp,
}

#[derive(Debug, Default, Clone, Copy, Serialize, Deserialize, ToSchema, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum VideoFormat {
    #[default]
    Original,
    H264,
    Av1,
}

#[derive(Debug, Default, Clone, Copy, Serialize, Deserialize, ToSchema, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Quality {
    High,
    #[default]
    Balanced,
    Small,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct VideoSettings {
    pub format: VideoFormat,
    pub resolution: Option<u16>,
    #[serde(default)]
    pub quality: Option<Quality>,
}

fn parse<T: serde::de::DeserializeOwned>(value: Option<String>) -> Result<Option<T>> {
    value
        .map(|v| serde_json::from_str(&v).map_err(|_| bad("无法读取处理设置")))
        .transpose()
}
impl Processing {
    pub fn decode(s: Option<String>) -> Result<Self> {
        Ok(parse(s)?.unwrap_or_default())
    }
    pub fn encode(&self) -> Result<String> {
        serde_json::to_string(self).map_err(|_| bad("无法保存处理设置"))
    }
    pub fn validate(&self) -> Result<()> {
        if let Some(i) = &self.image
            && (i.max_width.is_some_and(|v| !(1..=16384).contains(&v))
                || i.quality.is_some_and(|v| !(1..=100).contains(&v)))
        {
            return Err(bad("图片尺寸或画质超出范围"));
        }
        if let Some(v) = &self.video
            && (v
                .resolution
                .is_some_and(|r| !matches!(r, 720 | 1080 | 1440 | 2160))
                || (v.format == VideoFormat::Original
                    && (v.resolution.is_some() || v.quality.is_some())))
        {
            return Err(bad("视频处理设置无效"));
        }
        Ok(())
    }
    pub async fn profile(db: &sqlx::SqlitePool, owner: &str) -> Result<Self> {
        let r = sqlx::query("SELECT image_settings,video_settings FROM users WHERE id=?")
            .bind(owner)
            .fetch_one(db)
            .await?;
        Ok(Self {
            image: parse(r.get("image_settings"))?,
            video: parse(r.get("video_settings"))?,
        })
    }
    pub async fn remember(tx: &mut Tx<'_>, batch: &str, owner: &str) -> Result<()> {
        // The revision survives deletion and VACUUM. An older resumed import must not
        // overwrite a newer selection for the same media type.
        sqlx::query("UPDATE users SET image_settings=json_extract(i.processing,'$.image'),image_revision=i.revision FROM imports i WHERE users.id=? AND i.id=? AND i.owner=users.id AND i.revision>image_revision AND json_type(i.processing,'$.image')='object'").bind(owner).bind(batch).execute(&mut **tx).await?;
        sqlx::query("UPDATE users SET video_settings=json_extract(i.processing,'$.video'),video_revision=i.revision FROM imports i WHERE users.id=? AND i.id=? AND i.owner=users.id AND i.revision>video_revision AND json_type(i.processing,'$.video')='object'").bind(owner).bind(batch).execute(&mut **tx).await?;
        Ok(())
    }
}
