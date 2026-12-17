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

// Only for the local ravif encoder. It writes one absolute extent per item,
// primary item 1, and 7-bit property indices. Reject any change in layout.
pub(super) fn attach_icc(data: &mut Vec<u8>, icc: &[u8]) -> Option<()> {
    fn child(d: &[u8], mut pos: usize, end: usize, name: &[u8; 4]) -> Option<(usize, usize)> {
        while pos < end {
            let (8, size) = bounds(d.get(pos..end)?)? else {
                return None;
            };
            if size < 8 || size > end - pos {
                return None;
            }
            if &d[pos + 4..pos + 8] == name {
                return Some((pos, pos + size));
            }
            pos += size;
        }
        None
    }
    fn increase(d: &mut [u8], at: usize, n: u32) -> Option<()> {
        let v = u32::from_be_bytes(d.get(at..at + 4)?.try_into().ok()?);
        d[at..at + 4].copy_from_slice(&v.checked_add(n)?.to_be_bytes());
        Some(())
    }
    let (meta, end) = child(data, 0, data.len(), b"meta")?;
    let (mdat, media_end) = child(data, end, data.len(), b"mdat")?;
    let (loc, le) = child(data, meta + 12, end, b"iloc")?;
    let (props, pe) = child(data, meta + 12, end, b"iprp")?;
    let (container, insert) = child(data, props + 8, pe, b"ipco")?;
    let (assoc, ae) = child(data, insert, pe, b"ipma")?;
    if le > insert
        || data.get(loc + 8..loc + 14)? != b"\0\0\0\0\x44\0"
        || data.get(assoc + 8..assoc + 12)? != [0; 4]
        || data.get(assoc + 16..assoc + 18)? != [0, 1]
    {
        return None;
    }
    let count = u16::from_be_bytes(data.get(loc + 14..loc + 16)?.try_into().ok()?) as usize;
    if !(1..=2).contains(&count) || le != loc + 16 + count * 14 || assoc + 19 > ae {
        return None;
    }
    if data.get(assoc + 12..assoc + 16)? != (count as u32).to_be_bytes()
        || assoc + 19 + usize::from(data[assoc + 18]) > ae
    {
        return None;
    }
    let mut index = 1u8;
    let mut pos = container + 8;
    while pos < insert {
        let (8, size) = bounds(data.get(pos..insert)?)? else {
            return None;
        };
        if size < 8 || size > insert - pos || index >= 127 || &data[pos + 4..pos + 8] == b"colr" {
            return None;
        }
        index += 1;
        pos += size;
    }
    let size = u32::try_from(icc.len() + 12).ok()?;
    // Every extent must still point to the same coded bytes after insertion.
    let mut next = mdat + 8;
    for i in 0..count {
        let item = loc + 16 + i * 14;
        if data[item + 2..item + 6] != [0, 0, 0, 1] {
            return None;
        }
        let offset = u32::from_be_bytes(data[item + 6..item + 10].try_into().ok()?) as usize;
        let length = u32::from_be_bytes(data[item + 10..item + 14].try_into().ok()?) as usize;
        if offset != next || length == 0 {
            return None;
        }
        next = next.checked_add(length)?;
    }
    if next != media_end {
        return None;
    }
    for i in 0..count {
        increase(data, loc + 16 + i * 14 + 6, size + 1)?;
    }
    increase(data, meta, size + 1)?;
    increase(data, props, size + 1)?;
    increase(data, container, size)?;
    increase(data, assoc, 1)?;
    data[assoc + 18] = data[assoc + 18].checked_add(1)?;
    data.insert(assoc + 19, index);
    data.splice(
        insert..insert,
        size.to_be_bytes()
            .into_iter()
            .chain(*b"colrprof")
            .chain(icc.iter().copied()),
    );
    Some(())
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
