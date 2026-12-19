pub(super) const LIMIT: usize = 256;

// Only cut before known starters, not arbitrary scalar boundaries. In particular
// combining marks, emoji modifiers, ZWJ sequences, flags and Indic conjuncts
// must stay intact. Prefer rejecting an oversized opaque span to splitting it.
fn safe_cut(left: char, right: char) -> bool {
    let starter = |c: char| {
        c.is_ascii()
            || matches!(c as u32,
                0xc0..=0x2af | 0x400..=0x482 | 0x48a..=0x52f | 0x3041..=0x3096 |
                0x30a1..=0x30ff | 0x3400..=0x9fff | 0xac00..=0xd7a3 |
                0x1f300..=0x1f3fa | 0x1f400..=0x1faff)
    };
    let tail = matches!(left as u32, 0x300..=0x36f | 0xfe00..=0xfe0f | 0x1f3fb..=0x1f3ff);
    (starter(left) || tail) && starter(right) && !(left == '\r' && right == '\n')
}

pub(super) fn phrase_boundary(chars: &[(char, usize)], ready: bool, flush: bool) -> Option<usize> {
    let mut space = None;
    let mut cut = None;
    for (index, &(ch, offset)) in chars.iter().take(LIMIT).enumerate() {
        let end = index + 1;
        let Some(&(next, next_offset)) = chars.get(end) else {
            if ready {
                return Some(end);
            }
            break;
        };
        // A rendered link label or inline code span shares a source offset.
        if offset == next_offset {
            continue;
        }
        if next.is_whitespace()
            && !ch.is_whitespace()
            && (ch != '.' || !is_abbreviation(chars, index))
        {
            if matches!(ch, '.' | '!' | '?' | '。' | '！' | '？') {
                return Some(end);
            }
            space = Some(end);
        }
        if safe_cut(ch, next) {
            cut = Some(end);
        }
    }
    if chars.len() > LIMIT {
        // Zero signals an unsplittable span; the request layer rejects
        // non-advancing offsets instead of dropping the remaining line.
        return Some(space.or(cut).unwrap_or_default());
    }
    if flush { space } else { None }
}

fn is_abbreviation(chars: &[(char, usize)], period: usize) -> bool {
    let before = chars.get(..period).unwrap_or(&[]);
    let start = before
        .iter()
        .rposition(|(character, _)| character.is_whitespace())
        .map_or(0, |index| index + 1);
    let token_chars = chars.get(start..=period).unwrap_or(&[]);
    let token = token_chars
        .iter()
        .map(|(character, _)| character.to_ascii_lowercase())
        .collect::<String>();
    [
        "mr.", "mrs.", "ms.", "dr.", "prof.", "sr.", "jr.", "st.", "vs.", "etc.", "e.g.", "i.e.",
        "no.",
    ]
    .contains(&token.as_str())
        || token.len() == 2
            && token.ends_with('.')
            && token
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphabetic)
}
