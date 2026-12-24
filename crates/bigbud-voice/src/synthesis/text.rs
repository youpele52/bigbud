#[path = "text.boundary.rs"]
mod boundary;

#[derive(Clone, Copy, Default)]
pub(super) struct ReadingOptions {
    pub blocks: bool,
    pub inline: bool,
    pub paths: bool,
    pub urls: bool,
}

pub(super) fn next_phrase(
    text: &str,
    offset: usize,
    finished: bool,
    flush: bool,
    options: ReadingOptions,
) -> Option<(String, usize)> {
    if offset > text.len() || !text.is_char_boundary(offset) {
        return None;
    }

    if offset == text.len() {
        return None;
    }
    let (mut start, in_code) = context(text, offset)?;
    // Replay Markdown, not speech, when resuming within a label or multiline span.
    loop {
        let line = text.get(start..)?.split('\n').next()?;
        let trimmed = line.trim_start();
        let end = start + line.len();
        if is_fence(trimmed) || in_code && !options.blocks || is_noise_line(trimmed) {
            if end >= offset {
                return (finished || end < text.len())
                    .then(|| (String::new(), (end + 1).min(text.len())));
            }
            start = end + 1;
            continue;
        }
        let content = start + line.len() - trimmed.len() + markdown_prefix_len(trimmed);
        let mut output = scan::Output::new(offset, options);
        let (end, ready) = output.line(text, content, end, finished, in_code)?;
        if end < offset {
            start = end + 1;
            continue;
        }
        let Some(count) = boundary::phrase_boundary(&output.chars, ready, flush) else {
            return ready.then(|| (String::new(), (end + 1).min(text.len())));
        };
        if count == 0 {
            return Some((String::new(), offset));
        }
        let chars = output.chars.get(..count)?;
        return Some((normalize(chars, &output.hidden), chars.last()?.1));
    }
}

// Only a backtick on an earlier line of this paragraph can open a span
// containing the cursor. A partial current line cannot establish a fence.
fn context(text: &str, offset: usize) -> Option<(usize, bool)> {
    let mut fence = None;
    let mut start = 0;
    let mut replay = None;
    for raw in text.get(..offset)?.split_inclusive('\n') {
        let Some(line) = raw.strip_suffix('\n') else {
            break;
        };
        let trimmed = line.trim_start();
        if let Some(marker) = fence_marker(trimmed) {
            match fence {
                Some((character, length))
                    if marker.0 == character
                        && marker.1 >= length
                        && marker.2.trim().is_empty() =>
                {
                    fence = None
                }
                None => fence = Some((marker.0, marker.1)),
                _ => {}
            }
            replay = None;
        } else if trimmed.is_empty() {
            replay = None;
        } else if fence.is_none() && line.contains('`') {
            replay.get_or_insert(start);
        }
        start += raw.len();
    }
    Some((replay.unwrap_or(start), fence.is_some()))
}

fn is_fence(line: &str) -> bool {
    fence_marker(line).is_some()
}

fn fence_marker(line: &str) -> Option<(u8, usize, &str)> {
    let character = *line.as_bytes().first()?;
    if character != b'`' && character != b'~' {
        return None;
    }
    let length = line.bytes().take_while(|byte| *byte == character).count();
    let suffix = line.get(length..)?;
    (length >= 3 && !(character == b'`' && suffix.contains('`')))
        .then_some((character, length, suffix))
}

fn is_noise_line(line: &str) -> bool {
    let line = line.trim();
    line.starts_with("diff --")
        || line
            .strip_prefix("index ")
            .and_then(|rest| rest.split_whitespace().next())
            .and_then(|range| range.split_once(".."))
            .is_some_and(|(old, new)| {
                [old, new]
                    .iter()
                    .all(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_hexdigit()))
            })
        || line.starts_with("--- ")
        || line.starts_with("+++ ")
        || line.starts_with("@@")
        || line.starts_with('|')
        || line.chars().all(|character| {
            character == '-' || character == '|' || character == ':' || character.is_whitespace()
        })
}

fn markdown_prefix_len(line: &str) -> usize {
    let bytes = line.as_bytes();
    let mut index = 0;
    while index < 6 && bytes.get(index) == Some(&b'#') {
        index += 1;
    }
    if index > 0 && bytes.get(index) == Some(&b' ') {
        return index + 1;
    }
    if line.starts_with("> ") {
        return 2;
    }
    let digits = bytes
        .iter()
        .take_while(|byte| byte.is_ascii_digit())
        .count();
    if (1..=3).contains(&digits)
        && bytes
            .get(digits..)
            .is_some_and(|suffix| suffix.starts_with(b". "))
    {
        return digits + 2;
    }
    if line.starts_with("- ") || line.starts_with("* ") || line.starts_with("+ ") {
        return 2;
    }
    0
}

fn normalize(chars: &[(char, usize)], hidden: &[usize]) -> String {
    let mut result = String::new();
    let mut previous = String::new();
    let mut index = 0;
    let mut gaps = hidden.iter().copied().peekable();
    for token in chars.split(|(ch, _)| ch.is_whitespace()) {
        let start = index;
        index += token.len() + 1;
        if token.is_empty() {
            continue;
        }
        let mut separated = false;
        while gaps.next_if(|gap| *gap <= start).is_some() {
            separated = true;
        }
        let word: String = token.iter().map(|(ch, _)| ch).collect();
        let plain = word.trim_matches(|ch: char| !ch.is_alphanumeric());
        if separated
            && ["and", "or", "but"]
                .iter()
                .any(|c| plain.eq_ignore_ascii_case(c))
            && previous.eq_ignore_ascii_case(plain)
        {
            result.push_str(word.trim_start_matches(char::is_alphanumeric));
            continue;
        }
        previous.clear();
        previous.push_str(plain);
        if !result.is_empty() && !word.starts_with(['.', ',', '!', '?', ';', ':']) {
            result.push(' ');
        }
        result.push_str(&word);
    }
    result
}

#[path = "text.scan.rs"]
mod scan;

#[cfg(test)]
#[path = "text.test.rs"]
mod tests;
