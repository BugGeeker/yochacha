//! Deterministic, seekable ZIP. Only headers and the directory live in memory.
//! STORE maps every payload byte directly to an offset in its immutable variant.
use super::Entry;
use crate::http::error::{Result, bad};

pub(super) struct Layout {
    pub parts: Vec<Part>,
    pub length: u64,
}

pub(super) struct Part {
    pub offset: u64,
    pub data: Data,
}
pub(super) enum Data {
    Bytes(Vec<u8>),
    File(usize),
}

fn word(buf: &mut Vec<u8>, n: u16) {
    buf.extend(n.to_le_bytes())
}
fn int(buf: &mut Vec<u8>, n: u32) {
    buf.extend(n.to_le_bytes())
}
fn long(buf: &mut Vec<u8>, n: u64) {
    buf.extend(n.to_le_bytes())
}

const LIMIT: u64 = u32::MAX as u64;
fn header(buf: &mut Vec<u8>, file: &Entry, local: Option<u64>) {
    let big = file.size >= LIMIT;
    let far = local.is_some_and(|n| n >= LIMIT);
    let extra = if big { 16 } else { 0 } + if far { 8 } else { 0 };
    let version = if big || far { 45 } else { 20 };
    if local.is_some() {
        int(buf, 0x02014b50);
        word(buf, version);
    } else {
        int(buf, 0x04034b50)
    }
    word(buf, version);
    word(buf, 1 << 11); // UTF-8
    word(buf, 0);
    word(buf, 0);
    word(buf, 33); // Fixed 1980-01-01, even after a server restart.
    int(buf, file.crc);
    for _ in 0..2 {
        int(buf, file.size.min(LIMIT) as u32)
    }
    word(buf, file.name.len() as u16);
    word(buf, if extra > 0 { extra + 4 } else { 0 });
    if let Some(offset) = local {
        word(buf, 0);
        word(buf, 0);
        word(buf, 0);
        int(buf, 0);
        int(buf, offset.min(LIMIT) as u32);
    }
    buf.extend(file.name.as_bytes());
    // ZIP64 extended info contains only fields whose legacy values overflow.
    if extra > 0 {
        word(buf, 1);
        word(buf, extra);
        if big {
            long(buf, file.size);
            long(buf, file.size)
        }
        if far {
            long(buf, local.unwrap())
        }
    }
}

impl Layout {
    pub fn build(files: &[Entry]) -> Result<Self> {
        let mut parts = Vec::with_capacity(files.len() * 2 + 1);
        let mut directory = Vec::new();
        let mut offset = 0u64;
        let invalid = || bad("文件大小无效");
        for (index, file) in files.iter().enumerate() {
            if file.size == 0 || file.name.len() > u16::MAX as usize {
                return Err(invalid());
            }
            let mut local = Vec::new();
            header(&mut local, file, None);
            header(&mut directory, file, Some(offset));
            let start = offset.checked_add(local.len() as u64).ok_or_else(invalid)?;
            parts.push(Part {
                offset,
                data: Data::Bytes(local),
            });
            parts.push(Part {
                offset: start,
                data: Data::File(index),
            });
            offset = start.checked_add(file.size).ok_or_else(invalid)?;
        }
        let size = directory.len() as u64;
        let count = files.len() as u64;
        let n = count.min(u16::MAX as u64) as u16;
        let d = &mut directory;
        if offset >= LIMIT || size >= LIMIT || n == u16::MAX {
            int(d, 0x06064b50);
            long(d, 44);
            word(d, 45);
            word(d, 45);
            int(d, 0);
            int(d, 0);
            long(d, count);
            long(d, count);
            long(d, size);
            long(d, offset);
            int(d, 0x07064b50);
            int(d, 0);
            long(d, offset.checked_add(size).ok_or_else(invalid)?);
            int(d, 1);
        }
        int(d, 0x06054b50);
        int(d, 0);
        word(d, n);
        word(d, n);
        int(d, size.min(LIMIT) as u32);
        int(d, offset.min(LIMIT) as u32);
        word(d, 0);
        let length = offset.checked_add(d.len() as u64).ok_or_else(invalid)?;
        parts.push(Part {
            offset,
            data: Data::Bytes(directory),
        });
        Ok(Self { parts, length })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(size: u64) -> Entry {
        Entry {
            asset: String::new(),
            version: String::new(),
            name: "x".into(),
            size,
            crc: 0,
        }
    }

    #[test]
    fn zip64_size_and_offset_are_independent() {
        // First file hits the reserved size sentinel. The second file is
        // small, but its local header can only be addressed with 64 bits.
        let layout = Layout::build(&[entry(LIMIT), entry(1)]).unwrap();
        assert_eq!(layout.parts[1].offset, 30 + 1 + 20);
        let second = layout.parts[2].offset;
        assert_eq!(second, LIMIT + 51);
        assert_eq!(layout.parts[3].offset, second + 31);
        let directory = &layout.parts[4];
        let Data::Bytes(d) = &directory.data else {
            panic!()
        };
        let next = 46 + 1 + 20;
        assert_eq!(&d[51..59], &LIMIT.to_le_bytes());
        assert_eq!(&d[59..next], &LIMIT.to_le_bytes());
        assert_eq!(&d[next + 51..next + 59], &second.to_le_bytes());
        let end = next + 59;
        assert_eq!(&d[end..end + 4], b"PK\x06\x06");
        assert_eq!(&d[end + 48..end + 56], &directory.offset.to_le_bytes());
        assert_eq!(layout.length, directory.offset + d.len() as u64);
    }

    #[test]
    fn invalid_sizes_are_rejected_before_streaming() {
        assert!(Layout::build(&[entry(0)]).is_err());
        assert!(Layout::build(&[entry(u64::MAX)]).is_err());
    }
}
