use moxcms::ColorProfile;

// Compare the actual D50 matrix and transfer functions, never a localized profile name.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(super) enum Space {
    Srgb,
    Wide,
    Unknown,
}

// Bound the directory before parsing variable-size tags. Matrix profiles may
// share payloads (e.g. all three TRCs), but each signature must be unique.
fn matrix_profile(bytes: &[u8]) -> Option<ColorProfile> {
    if bytes.len() > 1 << 20
        || bytes.get(..4)? != (bytes.len() as u32).to_be_bytes()
        || !matches!(bytes.get(12..16)?, b"mntr" | b"spac" | b"scnr")
        || bytes.get(16..24)? != b"RGB XYZ "
        || bytes.get(36..40)? != b"acsp"
    {
        return None;
    }
    let count = u32::from_be_bytes(bytes.get(128..132)?.try_into().ok()?) as usize;
    if count > 128 {
        return None;
    }
    let end = 132 + count * 12;
    let mut seen = std::collections::HashSet::new();
    for entry in bytes.get(132..end)?.chunks_exact(12) {
        let sig = &entry[..4];
        let offset = u32::from_be_bytes(entry[4..8].try_into().ok()?) as usize;
        let size = u32::from_be_bytes(entry[8..].try_into().ok()?) as usize;
        if !seen.insert(sig)
            || matches!(&sig[..3], b"A2B" | b"B2A" | b"D2B" | b"B2D")
            || offset < end
            || size < 8
            || offset.checked_add(size)? > bytes.len()
        {
            return None;
        }
    }
    ColorProfile::new_from_slice(bytes).ok()
}

pub(super) fn classify(bytes: &[u8]) -> Space {
    let Some(p) = matrix_profile(bytes) else {
        return Space::Unknown;
    };
    for (reference, space) in [
        (ColorProfile::new_srgb(), Space::Srgb),
        (ColorProfile::new_display_p3(), Space::Wide),
        (ColorProfile::new_adobe_rgb(), Space::Wide),
    ] {
        let matches = [
            (p.white_point, reference.white_point),
            (p.red_colorant, reference.red_colorant),
            (p.green_colorant, reference.green_colorant),
            (p.blue_colorant, reference.blue_colorant),
        ]
        .into_iter()
        .all(|(a, b)| {
            (a.x - b.x).abs() < 0.002 && (a.y - b.y).abs() < 0.002 && (a.z - b.z).abs() < 0.002
        });
        if !matches {
            continue;
        }
        let Some(expected) = reference
            .red_trc
            .and_then(|c| c.make_linear_evaluator().ok())
        else {
            continue;
        };
        if [&p.red_trc, &p.green_trc, &p.blue_trc]
            .into_iter()
            .all(|curve| {
                let Some(actual) = curve.as_ref().and_then(|c| c.make_linear_evaluator().ok())
                else {
                    return false;
                };
                (0..=255).all(|i| {
                    let x = i as f32 / 255.;
                    (actual.evaluate_value(x) - expected.evaluate_value(x)).abs() < 0.002
                })
            })
        {
            return space;
        }
    }
    Space::Unknown
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_ambiguous_profiles_even_with_srgb_primaries() {
        let valid = ColorProfile::new_srgb().encode().unwrap();
        for n in 0..132 {
            assert_eq!(classify(&valid[..n]), Space::Unknown);
        }
        let mut duplicate = valid.clone();
        duplicate.copy_within(132..136, 144);
        assert_eq!(classify(&duplicate), Space::Unknown);
        for (offset, value) in [(12, b"link"), (36, b"bad!"), (68, b"bad!"), (132, b"D2B0")] {
            let mut invalid = valid.clone();
            invalid[offset..offset + 4].copy_from_slice(value);
            assert_eq!(classify(&invalid), Space::Unknown);
        }
        let mut different_gamma = ColorProfile::new_srgb();
        different_gamma.green_trc = ColorProfile::new_adobe_rgb().green_trc;
        assert_eq!(classify(&different_gamma.encode().unwrap()), Space::Unknown);
    }
}
