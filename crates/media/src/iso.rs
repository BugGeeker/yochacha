// ISO BMFF boxes can use either a 32-bit or a 64-bit size. A size of
// zero covers the remaining file. Never treat the minor version as a brand.
fn bounds(data: &[u8]) -> Option<(usize, usize)> {
    match u32::from_be_bytes(data.get(..4)?.try_into().ok()?) {
        0 => Some((8, data.len())),
        1 => Some((
            16,
            usize::try_from(u64::from_be_bytes(data.get(8..16)?.try_into().ok()?)).ok()?,
        )),
        n => Some((8, n as usize)),
    }
}

pub fn iso_media(head: &[u8]) -> Option<(&'static str, &'static str)> {
    if head.get(4..8)? != b"ftyp" {
        return None;
    }
    let (start, end) = bounds(head)?;
    let data = head.get(start..end.min(head.len()))?;
    if data.len() < 8 {
        return None;
    }
    let brands = data
        .chunks_exact(4)
        .enumerate()
        .filter_map(|(i, b)| (i != 1).then_some(b));
    if brands.clone().any(|b| matches!(b, b"avif" | b"avis")) {
        return Some(("image", "image/avif"));
    }
    match &data[..4] {
        b"qt  " => Some(("video", "video/quicktime")),
        b"heic" | b"heix" | b"mif1" | b"msf1" => None,
        _ if brands.into_iter().any(|b| {
            matches!(
                b,
                b"isom"
                    | b"iso2"
                    | b"iso3"
                    | b"iso4"
                    | b"iso5"
                    | b"iso6"
                    | b"iso7"
                    | b"iso8"
                    | b"iso9"
                    | b"mp41"
                    | b"mp42"
                    | b"avc1"
                    | b"M4V "
                    | b"dash"
                    | b"MSNV"
                    | b"av01"
            )
        }) =>
        {
            Some(("video", "video/mp4"))
        }
        _ => None,
    }
}

// Still-image conversion cannot preserve sequences, auxiliary planes or ICC
// profiles. Inspect metadata only, never search opaque compressed mdat bytes.
pub fn simple_avif(mut data: &[u8]) -> bool {
    let mut meta = false;
    while !data.is_empty() {
        let Some((start, end)) = bounds(data) else {
            return false;
        };
        let Some(payload) = data.get(start..end) else {
            return false;
        };
        match &data[4..8] {
            b"ftyp"
                if payload
                    .chunks_exact(4)
                    .enumerate()
                    .any(|(i, b)| i != 1 && b == b"avis") =>
            {
                return false;
            }
            b"moov" => return false,
            b"meta" => {
                if payload
                    .windows(4)
                    .any(|w| matches!(w, b"auxC" | b"prof" | b"rICC" | b"irot" | b"imir"))
                {
                    return false;
                }
                meta = true;
            }
            _ => (),
        }
        data = &data[end..];
    }
    meta
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn brands_and_opaque_payload() {
        let head = b"\0\0\0\x01ftyp\0\0\0\0\0\0\0\x1cmif1....avif";
        assert_eq!(iso_media(head), Some(("image", "image/avif")));
        assert_eq!(iso_media(b"\0\0\0\x10ftypmif1avifavif"), None);
        assert_eq!(
            iso_media(b"\0\0\0\x10ftypmp42avif"),
            Some(("video", "video/mp4"))
        );
        let still = [head.as_slice(), b"\0\0\0\x0cmeta....\0\0\0\x10mdatavisprof"].concat();
        assert!(simple_avif(&still));
        assert!(!simple_avif(
            &[still.as_slice(), b"\0\0\0\x0cmetaauxC"].concat()
        ));
        assert!(!simple_avif(&still[..still.len() - 1]));
    }
}
