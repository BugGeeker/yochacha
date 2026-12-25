use crate::{Failure, Result, cover, thumbnail};
use serde_json::Value;
use std::{
    io::{Error, ErrorKind},
    process::Stdio,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Child,
};
use yo_storage::Writer;

// SVT-AV1 3+ interprets lp as a parallelism level. Older versions interpret
// the same bounded values as logical processor counts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Av1Plan {
    L1,
    L2,
    L3,
    L3WithCheck,
    L4WithCheck,
}

impl Av1Plan {
    pub fn checks_in_parallel(self) -> bool {
        matches!(self, Self::L3WithCheck | Self::L4WithCheck)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoEncoder {
    H264,
    Av1(Av1Plan),
}
impl VideoEncoder {
    fn decode_threads(self) -> &'static str {
        match self {
            Self::Av1(Av1Plan::L1) => "1",
            Self::Av1(Av1Plan::L3 | Av1Plan::L3WithCheck | Av1Plan::L4WithCheck) => "4",
            Self::H264 | Self::Av1(Av1Plan::L2) => "2",
        }
    }
    fn verify_threads(self) -> &'static str {
        // Serial verification (including fallback) runs after encoding.
        match self {
            Self::Av1(Av1Plan::L4WithCheck | Av1Plan::L3WithCheck) => "8",
            Self::Av1(Av1Plan::L3) => "6",
            _ => self.decode_threads(),
        }
    }
}

// Request final progress even for short clips. Limit intermediate reports
// to one per day to keep stdout small while feeding a long input.
const MP4_CHECK: &[&str] = &[
    "-nostats",
    "-stats_period",
    "86400",
    "-progress",
    "pipe:1",
    "-abort_on",
    "empty_output_stream",
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-f",
    "null",
    "-",
];

// FFmpeg can exit successfully at the end of any complete MP4 fragment.
// Only the final record counts; ignore any earlier progress snapshots.
fn decoded_seconds(report: &[u8]) -> Option<f64> {
    let report = std::str::from_utf8(report).ok()?;
    let mut lines = report.lines().rev();
    if lines.next()? != "progress=end" {
        return None;
    }
    let (mut frames, mut micros) = (None, None);
    for line in lines.take_while(|line| !line.starts_with("progress=")) {
        if let Some(n) = line.strip_prefix("frame=") {
            frames = n.trim().parse::<u64>().ok();
        } else if let Some(t) = line.strip_prefix("out_time_us=") {
            micros = t.trim().parse::<u64>().ok();
        }
    }
    let micros = micros?;
    if frames? == 0 || micros == 0 {
        return None;
    }
    Some(micros as f64 / 1_000_000.)
}

#[test]
fn requires_complete_final_decode_report() {
    assert_eq!(
        decoded_seconds(b"frame= 24\r\nout_time_us=1000000\r\nprogress=end\r\n"),
        Some(1.)
    );
    for bad in [
        &b""[..],
        b"frame=0\nout_time_us=1000000\nprogress=end\n",
        b"frame=12\nout_time_us=N/A\nprogress=end\n",
        b"frame=12\nout_time_us=500000\nprogress=continue\n",
        b"frame=2\nout_time_us=100000\nprogress=continue\nframe=12\nprogress=end\n",
    ] {
        assert_eq!(decoded_seconds(bad), None);
    }
}

#[must_use]
pub struct VideoCheck {
    encoder: VideoEncoder,
    decoded: Option<f64>,
}

impl VideoCheck {
    pub async fn verify(self, stored: &Source, duration: f64) -> Result<()> {
        if self.encoder == VideoEncoder::H264 {
            return stored.validate().await;
        }
        // Match the duration tolerance used when probing the candidate.
        let covers = |end: f64| (end - duration).abs() <= 0.5;
        if self.decoded.is_some_and(covers) {
            return Ok(());
        }
        let report = stored
            .small(
                "ffmpeg",
                &["-xerror", "-threads", self.encoder.verify_threads()],
                MP4_CHECK,
            )
            .await?;
        if decoded_seconds(&report).is_some_and(covers) {
            Ok(())
        } else {
            Err(Failure::Verify)
        }
    }
}

pub struct Source {
    pub url: String,
    pub authorization: String,
    pub format: &'static str,
}
pub struct Info {
    pub width: i64,
    pub height: i64,
    pub duration: f64,
    pub audio: usize,
    pub codec: String,
    pub simple: bool,
    pub still_sdr: bool,
    pub mp4_audio: bool,
}
impl Source {
    async fn spawn(
        &self,
        tool: &str,
        before: &[&str],
        after: &[&str],
        at_ms: Option<u64>,
        stdout: Stdio,
    ) -> Result<Child> {
        let mut cmd = crate::tools::ff_command(tool);
        // 清单仅使用服务端生成的回环端口和随机凭据，不拼接客户端输入。
        if self
            .url
            .strip_prefix("http://127.0.0.1:")
            .and_then(|s| s.strip_suffix("/source"))
            .is_none_or(|s| s.parse::<u16>().is_err())
            || !self
                .authorization
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err(Failure::Probe);
        }
        cmd.args(["-v", "error"])
            .args(if tool == "ffmpeg" {
                vec!["-nostdin"]
            } else {
                vec![]
            })
            .args(before);
        let direct = tool == "ffprobe";
        if direct {
            cmd.args([
                "-protocol_whitelist",
                "http,tcp",
                "-/headers",
                crate::tools::HEADERS,
                "-f",
                self.format,
                "-i",
                &self.url,
            ]);
        } else {
            cmd.args([
                "-protocol_whitelist",
                "pipe,http,tcp",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                "pipe:0",
            ]);
        }
        cmd.args(after)
            .stdin(Stdio::piped())
            .stdout(stdout)
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let mut p = cmd.spawn()?;
        let mut input = p.stdin.take().ok_or(Failure::Probe)?;
        let mut instructions = if direct {
            format!("X-Task: {}\r\n", self.authorization)
        } else {
            format!(
                "ffconcat version 1.0\nfile '{}'\noption headers 'X-Task: {}'\noption format_whitelist {}\n",
                self.url,
                self.authorization,
                if self.format == "mov" {
                    "mov,mp4,m4a,3gp,3g2,mj2"
                } else {
                    "matroska,webm"
                }
            )
        };
        // 清单内定位到就近关键帧。保留时间戳，再滤掉目标时间之前的帧。
        if let Some(ms) = at_ms {
            instructions.push_str(&format!("inpoint {}.{:03}\n", ms / 1000, ms % 1000));
        }
        input.write_all(instructions.as_bytes()).await?;
        drop(input);
        Ok(p)
    }
    async fn small(&self, tool: &str, before: &[&str], after: &[&str]) -> Result<Vec<u8>> {
        self.small_at(tool, before, after, None).await
    }
    async fn small_at(
        &self,
        tool: &str,
        before: &[&str],
        after: &[&str],
        at_ms: Option<u64>,
    ) -> Result<Vec<u8>> {
        let mut p = self
            .spawn(tool, before, after, at_ms, Stdio::piped())
            .await?;
        let mut data = Vec::new();
        let max = 16 * 1024 * 1024;
        p.stdout
            .take()
            .ok_or(Failure::Probe)?
            .take(max)
            .read_to_end(&mut data)
            .await?;
        if data.len() as u64 == max {
            return Err(Error::new(ErrorKind::InvalidData, "输出过大").into());
        }
        let status = p.wait().await?;
        if !status.success() {
            #[cfg(windows)]
            eprintln!("媒体处理失败 {tool} {status}");
            return Err(Failure::Probe);
        }
        Ok(data)
    }
    pub async fn probe(&self) -> Result<Info> {
        self.probe_with_limit(8192).await
    }

    // Only called for our own newly encoded still, with the import's memory
    // reservation held. Uploaded videos keep the tighter probe limit.
    pub async fn validate_avif(&self, expected: (i64, i64)) -> Result<()> {
        let info = self
            .probe_with_limit(i64::from(crate::picture::MAX_IMAGE_SIDE))
            .await?;
        if (info.width, info.height) != expected || info.codec != "av1" || info.audio != 0 {
            return Err(Failure::Verify);
        }
        self.validate().await
    }

    async fn probe_with_limit(&self, max_side: i64) -> Result<Info> {
        let args = [
            "-show_entries",
            "format=duration:stream=codec_type,codec_name,width,height,duration,pix_fmt,color_transfer,channels,sample_aspect_ratio,field_order:stream_side_data=rotation",
            "-of",
            "json",
        ];
        let data = self.small("ffprobe", &[], &args).await?;
        let v: Value = serde_json::from_slice(&data).map_err(|_| Failure::Probe)?;
        let streams = v["streams"].as_array().ok_or(Failure::Probe)?;
        let video = streams
            .iter()
            .find(|s| s["codec_type"] == "video")
            .ok_or(Failure::Probe)?;
        let audio = streams
            .iter()
            .filter(|s| s["codec_type"] == "audio")
            .count();
        let (mut width, mut height) = (
            video["width"].as_i64().ok_or(Failure::Probe)?,
            video["height"].as_i64().ok_or(Failure::Probe)?,
        );
        if width < 1 || height < 1 || width > max_side || height > max_side {
            return Err(Failure::Probe);
        }
        if video["side_data_list"][0]["rotation"].as_i64().unwrap_or(0) % 180 != 0 {
            std::mem::swap(&mut width, &mut height)
        }
        let duration = v["format"]["duration"]
            .as_str()
            .or(video["duration"].as_str())
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|d| d.is_finite() && *d > 0.)
            .unwrap_or(0.);
        let sdr = !matches!(
            video["color_transfer"].as_str(),
            Some("smpte2084" | "arib-std-b67")
        );
        let still_sdr = sdr
            && streams.len() == 1
            && matches!(
                video["pix_fmt"].as_str(),
                Some("yuv420p" | "yuvj420p" | "yuv422p" | "yuv444p" | "gbrp" | "gray")
            );
        // The encoder emits progressive square pixels. Avoid stretching
        // anamorphic video or losing interlaced fields during conversion.
        let simple = matches!(
            video["sample_aspect_ratio"].as_str(),
            None | Some("1:1" | "0:1" | "N/A")
        ) && matches!(
            video["field_order"].as_str(),
            None | Some("progressive" | "unknown")
        ) && streams.len() == audio + 1
            && audio <= 1
            && streams
                .iter()
                .all(|s| s["channels"].as_u64().unwrap_or(0) <= 2)
            && matches!(video["pix_fmt"].as_str(), Some("yuv420p" | "yuvj420p"))
            && sdr;
        Ok(Info {
            width,
            height,
            duration,
            audio,
            codec: video["codec_name"].as_str().unwrap_or_default().to_owned(),
            simple,
            still_sdr,
            mp4_audio: streams
                .iter()
                .all(|s| s["codec_type"] != "audio" || s["codec_name"] == "aac"),
        })
    }
    pub async fn full_frame(&self, info: &Info) -> Result<Vec<u8>> {
        let pixels = info.width * info.height;
        if pixels > 48 * 1024 * 1024 {
            return Err(Failure::Probe);
        }
        let mut p = self
            .spawn(
                "ffmpeg",
                &["-threads", "2"],
                &[
                    "-map",
                    "0:v:0",
                    "-frames:v",
                    "1",
                    "-c:v",
                    "png",
                    "-f",
                    "image2pipe",
                    "pipe:1",
                ],
                None,
                Stdio::piped(),
            )
            .await?;
        let mut data = Vec::new();
        let limit = 192 << 20;
        p.stdout
            .take()
            .ok_or(Failure::Probe)?
            .take(limit)
            .read_to_end(&mut data)
            .await?;
        if data.len() as u64 == limit || !p.wait().await?.success() {
            return Err(Failure::Probe);
        }
        Ok(data)
    }
    pub async fn still(&self) -> Result<Vec<u8>> {
        self.small(
            "ffmpeg",
            &["-threads", "2"],
            &[
                "-map",
                "0:v:0",
                "-vf",
                "scale=640:640:force_original_aspect_ratio=decrease",
                "-frames:v",
                "1",
                "-c:v",
                "png",
                "-f",
                "image2pipe",
                "pipe:1",
            ],
        )
        .await
    }
    /// 每次只保留当前候选与最佳小图，定位异常时尝试已有的首帧读取路径。
    pub async fn poster(&self, duration: f64) -> Result<(Vec<u8>, cover::Analysis)> {
        use tokio::time::{Duration, timeout};
        let mut best: Option<(Vec<u8>, cover::Analysis)> = None;
        let mut previous = None;
        if duration.is_finite() && duration > 0. {
            for percent in [10, 30, 50, 70, 90] {
                let ms = (duration * 10. * percent as f64) as u64;
                if previous.is_some_and(|v| ms.saturating_sub(v) < 80) {
                    continue;
                }
                previous = Some(ms);
                let before = ["-threads", "1", "-copyts", "-filter_threads", "1"];
                let args = [
                    "-map",
                    "0:v:0",
                    "-vf",
                    "select=gte(t\\,0),scale=640:640:force_original_aspect_ratio=decrease",
                    "-frames:v",
                    "1",
                    "-c:v",
                    "png",
                    "-f",
                    "image2pipe",
                    "pipe:1",
                ];
                let frame = timeout(
                    Duration::from_secs(6),
                    self.small_at("ffmpeg", &before, &args, Some(ms)),
                )
                .await;
                let Ok(Ok(bytes)) = frame else { continue };
                if bytes.is_empty() {
                    continue;
                }
                if let Ok(candidate) = poster_frame(bytes).await
                    && best
                        .as_ref()
                        .is_none_or(|(_, a)| candidate.1.quality > a.quality)
                {
                    best = Some(candidate);
                }
            }
        }
        if let Some(candidate) = best {
            return Ok(candidate);
        }
        let still = timeout(Duration::from_secs(8), self.still())
            .await
            .map_err(|_| Failure::Probe)??;
        poster_frame(still).await
    }
    pub async fn validate(&self) -> Result<()> {
        self.small(
            "ffmpeg",
            &["-xerror", "-threads", "2"],
            &["-map", "0:v:0", "-map", "0:a:0?", "-f", "null", "-"],
        )
        .await?;
        Ok(())
    }
    /// Complete verification against the probed duration of the stored MP4.
    pub async fn video(
        &self,
        encoder: VideoEncoder,
        crf: u8,
        dimensions: (i64, i64),
        writer: &mut Writer,
    ) -> Result<VideoCheck> {
        let quality = crf.to_string();
        let filter = format!(
            "scale={}:{}:flags=lanczos,setsar=1",
            dimensions.0, dimensions.1
        );
        let mut args = vec![
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-map_metadata",
            "-1",
            "-vf",
            &filter,
            "-pix_fmt",
            "yuv420p",
            "-g",
            "60",
        ];
        if let VideoEncoder::Av1(level) = encoder {
            args.extend([
                "-c:v",
                "libsvtav1",
                "-preset",
                "10",
                "-crf",
                &quality,
                "-svtav1-params",
                match level {
                    Av1Plan::L1 => "lp=1",
                    Av1Plan::L2 => "lp=2",
                    Av1Plan::L3 | Av1Plan::L3WithCheck => "lp=3",
                    Av1Plan::L4WithCheck => "lp=4",
                },
            ])
        } else {
            args.extend([
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                &quality,
                "-threads",
                "2",
                "-profile:v",
                "high",
            ])
        }
        args.extend(["-c:a", "aac", "-b:a", "128k", "-ac", "2"]);
        let before = [
            "-xerror",
            "-threads",
            encoder.decode_threads(),
            "-filter_threads",
            "2",
        ];
        // A standalone MP4 needs a populated sample table at the front.
        // Let the muxer reopen the same, unpublished inode for its second pass.
        // No filesystem path from the library or the client reaches FFmpeg.
        #[cfg(target_os = "linux")]
        if let Some(output) = writer.plain_output()? {
            args.extend([
                "-movflags",
                "+faststart",
                "-f",
                "mp4",
                "-y",
                "/proc/self/fd/1",
            ]);
            let mut child = self
                .spawn("ffmpeg", &before, &args, None, output.into())
                .await?;
            let mut poll = tokio::time::interval(std::time::Duration::from_millis(250));
            let status = loop {
                tokio::select! {
                    status = child.wait() => break status?,
                    _ = poll.tick() => writer.check_output_space()?,
                }
            };
            if !status.success() {
                return Err(Failure::Encode);
            }
            writer.hash_output().await?;
            // Verification must decode the finished, relocated file.
            return Ok(VideoCheck {
                encoder,
                decoded: None,
            });
        }
        args.extend([
            "-movflags",
            "+frag_keyframe+empty_moov+default_base_moof",
            "-f",
            "mp4",
            "pipe:1",
        ]);
        let mut p = self
            .spawn("ffmpeg", &before, &args, None, Stdio::piped())
            .await?;
        let mut stdout = p.stdout.take().ok_or(Failure::Encode)?;
        let mut check = match encoder {
            VideoEncoder::Av1(plan) if plan.checks_in_parallel() => StreamCheck::start().ok(),
            _ => None,
        };
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let n = stdout.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            writer.push(&buf[..n]).await?;
            if let Some(child) = &mut check
                && !child.feed(&buf[..n]).await
            {
                check = None;
            }
        }
        let status = p.wait().await?;
        if !status.success() {
            #[cfg(windows)]
            eprintln!("视频编码失败 {status}");
            return Err(Failure::Encode);
        }
        let decoded = match check {
            Some(child) => child.finish().await,
            None => None,
        };
        Ok(VideoCheck { encoder, decoded })
    }
}

// Only our own fragmented MP4 is piped to this decoder. Backpressure keeps
// the queue bounded; a broken or stalled pipe falls back to the stored file.
// Dropping the encode future kills both children, including on vault lock.
struct StreamCheck {
    child: Child,
    input: tokio::process::ChildStdin,
}

impl StreamCheck {
    const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

    fn start() -> std::io::Result<Self> {
        let mut child = crate::tools::ff_command("ffmpeg")
            .args([
                "-nostdin",
                "-v",
                "error",
                "-xerror",
                "-threads",
                "2",
                "-protocol_whitelist",
                "pipe",
                "-f",
                "mov",
                "-i",
                "pipe:0",
            ])
            .args(MP4_CHECK)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        let input = child
            .stdin
            .take()
            .ok_or_else(|| Error::other("missing FFmpeg stdin"))?;
        Ok(Self { child, input })
    }

    async fn feed(&mut self, bytes: &[u8]) -> bool {
        matches!(
            tokio::time::timeout(Self::TIMEOUT, self.input.write_all(bytes)).await,
            Ok(Ok(()))
        )
    }

    async fn finish(mut self) -> Option<f64> {
        drop(self.input);
        let read = async {
            let mut report = Vec::new();
            let n = self
                .child
                .stdout
                .take()?
                .take(4096)
                .read_to_end(&mut report)
                .await
                .ok()?;
            if n >= 4096 || !self.child.wait().await.ok()?.success() {
                return None;
            }
            decoded_seconds(&report)
        };
        tokio::time::timeout(Self::TIMEOUT, read)
            .await
            .ok()
            .flatten()
    }
}

async fn poster_frame(bytes: Vec<u8>) -> Result<(Vec<u8>, cover::Analysis)> {
    tokio::task::spawn_blocking(move || {
        let (_, _, thumb) = thumbnail(&bytes)?;
        let features = cover::from_thumbnail(&thumb)?;
        Ok((thumb, features))
    })
    .await
    .map_err(|_| Failure::Probe)?
}
