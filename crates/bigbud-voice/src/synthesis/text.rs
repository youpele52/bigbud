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

    let in_code = code_fence_before(text, offset);
    let (line_start, line_end, next_line) = line_at(text, offset)?;
    let complete = next_line.is_some();
    let line = text.get(line_start..line_end)?;
    let trimmed = line.trim_start();
    if is_fence(trimmed) {
        if !complete && !finished {
            return None;
        }
        return Some((String::new(), next_line.unwrap_or(text.len())));
    }
    if in_code && !options.blocks || is_noise_line(trimmed) {
        if !complete && !finished {
            return None;
        }
        return Some((String::new(), next_line.unwrap_or(text.len())));
    }

    let content_start = line_start + (line.len() - trimmed.len());
    let content_start = if offset <= content_start {
        content_start + markdown_prefix_len(trimmed)
    } else {
        offset
    };
    let chars = visible_chars(
        text,
        content_start.min(line_end),
        line_end,
        finished || complete,
        options,
        in_code,
    );
    let phrase_end = boundary::phrase_boundary(&chars, finished || complete, flush);
    let Some(end_index) = phrase_end else {
        if complete || finished {
            return Some((String::new(), next_line.unwrap_or(text.len())));
        }
        return None;
    };
    if end_index == 0 {
        return Some((String::new(), offset));
    }
    let end_offset = chars.get(end_index.checked_sub(1)?)?.1;
    let phrase = chars
        .get(..end_index)?
        .iter()
        .map(|(character, _)| character)
        .collect::<String>();
    let phrase = normalize(&phrase);
    Some((phrase, end_offset))
}

fn line_at(text: &str, offset: usize) -> Option<(usize, usize, Option<usize>)> {
    if offset == text.len() {
        return None;
    }
    let before = text.get(..offset)?;
    let after = text.get(offset..)?;
    let start = before.rfind('\n').map_or(0, |index| index + 1);
    let end = after.find('\n').map_or(text.len(), |index| offset + index);
    let next = (end < text.len()).then_some(end + 1);
    Some((start, end, next))
}

fn code_fence_before(text: &str, offset: usize) -> bool {
    let mut fence = None;
    let prefix = text.get(..offset).unwrap_or_default();
    for line in prefix.split_terminator('\n') {
        if let Some(marker) = fence_marker(line.trim_start()) {
            match fence {
                Some((character, length))
                    if marker.0 == character
                        && marker.1 >= length
                        && marker.2.trim().is_empty() =>
                {
                    fence = None;
                }
                None => fence = Some((marker.0, marker.1)),
                _ => {}
            }
        }
    }
    fence.is_some()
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
    (length >= 3).then_some((character, length, suffix))
}

fn is_noise_line(line: &str) -> bool {
    let line = line.trim();
    line.starts_with("diff --")
        || line.starts_with("index ")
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
    if digits > 0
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

fn visible_chars(
    text: &str,
    start: usize,
    end: usize,
    ready: bool,
    options: ReadingOptions,
    literal: bool,
) -> Vec<(char, usize)> {
    let mut visible = Vec::new();
    let mut index = start;
    while index < end && visible.len() <= boundary::LIMIT {
        let rest = text.get(index..end).unwrap_or_default();
        if rest.is_empty() {
            break;
        }
        if !literal
            && !ready
            && (rest.starts_with("![") || rest.starts_with('['))
            && rest.find(']').is_none_or(|close| close + 1 == rest.len())
        {
            break;
        }
        if !literal
            && rest.starts_with("![")
            && let Some(close) = rest.find(']')
        {
            let after = index + close + 1;
            if text
                .get(after..end)
                .is_some_and(|suffix| suffix.starts_with('('))
            {
                if let Some(link_end) = balanced_link_end(text, after, end) {
                    index = link_end;
                    continue;
                }
                break;
            }
        }
        if !literal
            && rest.starts_with('[')
            && let Some(close) = rest.find(']')
        {
            let after = index + close + 1;
            if text
                .get(after..end)
                .is_some_and(|suffix| suffix.starts_with('('))
            {
                if let Some(link_end) = balanced_link_end(text, after, end) {
                    let label = text.get(index + 1..index + close).unwrap_or_default();
                    // A label can itself display a URL, a path or inline code.
                    // It ends at the first closing bracket, so this pass cannot
                    // descend into another link. Keep the entire link atomic.
                    push_span(&mut visible, label, link_end, options, false);
                    index = link_end;
                    continue;
                }
                break;
            }
        }
        if !literal && rest.starts_with('`') {
            let ticks = rest.bytes().take_while(|byte| *byte == b'`').count();
            let marker = "`".repeat(ticks);
            let inner_start = index + ticks;
            let code = text.get(inner_start..end).unwrap_or_default();
            if let Some(close) = code.find(&marker) {
                let after = inner_start + close + ticks;
                if options.inline {
                    let value = code.get(..close).unwrap_or_default();
                    push_span(&mut visible, value, after, options, true);
                }
                index = after;
                continue;
            }
            break;
        }
        if rest
            .get(..7)
            .is_some_and(|s| s.eq_ignore_ascii_case("http://"))
            || rest
                .get(..8)
                .is_some_and(|s| s.eq_ignore_ascii_case("https://"))
        {
            let stop = rest.find(char::is_whitespace).unwrap_or(rest.len());
            let raw = rest.get(..stop).unwrap_or_default();
            let (url, punctuation) = split_trailing_punctuation(raw);
            if options.urls {
                push_plain(&mut visible, raw, index);
            } else {
                push_plain(&mut visible, punctuation, index + url.len());
            }
            index += stop;
            continue;
        }
        let Some(character) = rest.chars().next() else {
            break;
        };
        let next = index + character.len_utf8();
        if !options.paths && is_path_start(text, index, end) {
            let stop = rest.find(char::is_whitespace).unwrap_or(rest.len());
            let path = rest.get(..stop).unwrap_or_default();
            let (path, punctuation) = split_trailing_punctuation(path);
            let punctuation_start = index + path.len();
            push_plain(&mut visible, punctuation, punctuation_start);
            index += stop.max(character.len_utf8());
            continue;
        }
        if !literal && matches!(character, '*' | '_' | '~') {
            index = next;
            continue;
        }
        visible.push((character, next));
        index = next;
    }
    visible
}

fn balanced_link_end(text: &str, open: usize, end: usize) -> Option<usize> {
    let mut depth = 0usize;
    for (relative, character) in text.get(open..end)?.char_indices() {
        match character {
            '(' => depth += 1,
            ')' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return Some(open + relative + 1);
                }
            }
            _ => {}
        }
    }
    None
}

fn is_path_start(text: &str, index: usize, end: usize) -> bool {
    let value = text.get(index..end).unwrap_or_default();
    let character = value.chars().next().unwrap_or('\0');
    let boundary = index == 0
        || text
            .get(..index)
            .and_then(|prefix| prefix.chars().next_back())
            .is_some_and(char::is_whitespace);
    if !boundary {
        return false;
    }
    let token = value.split_whitespace().next().unwrap_or("");
    character == '/'
        || token.starts_with("./")
        || token.starts_with("../")
        || token.starts_with("~/")
        || token.contains('\\')
        || (token.contains('/')
            && token
                .rsplit('/')
                .next()
                .is_some_and(|name| name.contains('.')))
}

fn push_plain(output: &mut Vec<(char, usize)>, value: &str, start: usize) {
    for (relative, character) in value.char_indices() {
        output.push((character, start + relative + character.len_utf8()));
    }
}

// Keep each span atomic so a later phrase never starts inside Markdown.
// A long unbreakable span must not halt playback of the surrounding prose.
fn push_span(
    output: &mut Vec<(char, usize)>,
    value: &str,
    end: usize,
    options: ReadingOptions,
    literal: bool,
) {
    let span = visible_chars(value, 0, value.len(), true, options, literal);
    if span.len() <= boundary::LIMIT {
        output.extend(span.into_iter().map(|(ch, _)| (ch, end)));
    }
}

fn split_trailing_punctuation(value: &str) -> (&str, &str) {
    let split = value
        .char_indices()
        .rev()
        .take_while(|(_, character)| matches!(character, '.' | ',' | '!' | '?' | ';' | ':'))
        .last()
        .map_or(value.len(), |(index, _)| index);
    value
        .get(..split)
        .zip(value.get(split..))
        .unwrap_or((value, ""))
}

fn normalize(value: &str) -> String {
    let spaced = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut punctuation_fixed = String::new();
    for character in spaced.chars() {
        if matches!(character, '.' | ',' | '!' | '?' | ';' | ':')
            && punctuation_fixed.ends_with(' ')
        {
            punctuation_fixed.pop();
        }
        punctuation_fixed.push(character);
    }
    let mut words = Vec::new();
    for word in punctuation_fixed.split_whitespace() {
        let conjunction = word
            .trim_matches(|character: char| !character.is_alphanumeric())
            .to_ascii_lowercase();
        if matches!(conjunction.as_str(), "and" | "or" | "but")
            && words.last().is_some_and(|previous: &&str| {
                previous
                    .trim_matches(|character: char| !character.is_alphanumeric())
                    .eq_ignore_ascii_case(&conjunction)
            })
        {
            continue;
        }
        words.push(word);
    }
    words.join(" ")
}

#[cfg(test)]
#[path = "text.test.rs"]
mod tests;
