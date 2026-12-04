pub(super) fn renamed_name(original: &[u8], attempt: u32) -> Vec<u8> {
    let extension = original
        .iter()
        .rposition(|byte| *byte == b'.')
        .filter(|index| *index > 0)
        .unwrap_or(original.len());
    let Some(stem) = original.get(..extension) else {
        return original.to_vec();
    };
    let Some(suffix) = original.get(extension..) else {
        return original.to_vec();
    };
    let mut output = Vec::with_capacity(original.len() + 16);
    output.extend_from_slice(stem);
    output.extend_from_slice(format!(" ({attempt})").as_bytes());
    output.extend_from_slice(suffix);
    output
}

pub(super) fn renamed_component(original: &[u8], attempt: u8, directory: bool) -> Vec<u8> {
    if attempt == 0 {
        return original.to_vec();
    }
    let suffix = format!(" ({})", u16::from(attempt) + 1).into_bytes();
    let (stem, extension) = if directory {
        (original, &[][..])
    } else {
        let split = original
            .iter()
            .rposition(|byte| *byte == b'.')
            .filter(|index| *index > 0)
            .unwrap_or(original.len());
        (
            original.get(..split).unwrap_or_default(),
            original.get(split..).unwrap_or_default(),
        )
    };
    let max_stem = 255usize
        .saturating_sub(suffix.len())
        .saturating_sub(extension.len());
    let stem_len = stem.len().min(max_stem);
    let mut output = Vec::with_capacity(stem_len + suffix.len() + extension.len());
    output.extend_from_slice(stem.get(..stem_len).unwrap_or_default());
    output.extend_from_slice(&suffix);
    output.extend_from_slice(extension);
    output
}
