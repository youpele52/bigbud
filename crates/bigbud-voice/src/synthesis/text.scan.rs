use super::{ReadingOptions, boundary, is_fence};

pub(super) struct Output {
    pub chars: Vec<(char, usize)>,
    pub hidden: Vec<usize>,
    offset: usize,
    options: ReadingOptions,
}

impl Output {
    pub fn new(offset: usize, options: ReadingOptions) -> Self {
        Self {
            chars: Vec::new(),
            hidden: Vec::new(),
            offset,
            options,
        }
    }

    fn hide(&mut self) {
        let at = self.chars.len();
        if at != 0 && self.hidden.last() != Some(&at) {
            self.hidden.push(at);
        }
    }

    fn push(&mut self, ch: char, end: usize) {
        if end <= self.offset {
            return;
        }
        // Wait for the next visible character: punctuation and an unfinished
        // streaming tail must not acquire a synthetic trailing space.
        if self.hidden.last() == Some(&self.chars.len())
            && ch.is_alphanumeric()
            && self
                .chars
                .last()
                .is_some_and(|(prev, _)| prev.is_alphanumeric())
        {
            self.chars.push((' ', end - ch.len_utf8()));
        }
        self.chars.push((ch, end));
    }

    fn plain(&mut self, value: &str, start: usize) {
        for (relative, ch) in value.char_indices() {
            self.push(ch, start + relative + ch.len_utf8());
            if self.chars.len() > boundary::LIMIT {
                break;
            }
        }
    }

    // Keep interior byte positions for phrase cuts. Only the last visible
    // character consumes the closing delimiter and any hidden destination.
    fn span(&mut self, value: &str, start: usize, after: usize, literal: bool) -> Option<()> {
        if after <= self.offset {
            return Some(());
        }
        let before = self.chars.len();
        let offset = self.offset;
        self.offset = offset.saturating_sub(start);
        self.line(value, 0, value.len(), true, literal)?;
        self.offset = offset;
        if self.chars.len() == before {
            self.hide();
        } else {
            for (_, position) in self.chars.get_mut(before..)? {
                *position += start;
            }
            if self.chars.len() <= boundary::LIMIT {
                self.chars.last_mut()?.1 = after;
            }
        }
        Some(())
    }

    pub fn line(
        &mut self,
        text: &str,
        mut index: usize,
        mut end: usize,
        finished: bool,
        literal: bool,
    ) -> Option<(usize, bool)> {
        let mut destinations = Destinations::default();
        let mut next_close = None;
        while index < end && self.chars.len() <= boundary::LIMIT {
            let rest = text.get(index..end)?;
            let ready = finished || end < text.len();
            if !literal && (rest.starts_with('[') || rest.starts_with("![")) {
                let image = rest.starts_with('!');
                // Reuse a closing bracket across consecutive unmatched openers.
                let close = match next_close {
                    Some((limit, position)) if limit == end && position >= index => {
                        (position < end).then_some(position - index)
                    }
                    _ => {
                        let found = rest.find(']');
                        next_close = Some((end, found.map_or(end, |n| index + n)));
                        found
                    }
                };
                if !ready && close.is_none_or(|n| n + 1 == rest.len()) {
                    return Some((end, false));
                }
                if let Some(close) = close {
                    let after = index + close + 1;
                    if text.get(after..end)?.starts_with('(') {
                        let link = destinations.lookup(text, after, end);
                        if link.is_none() && !ready {
                            return Some((end, false));
                        }
                        // A broken destination is ordinary text. Resume just past
                        // '(' so URL/path filtering starts at a token boundary.
                        let next = link.unwrap_or(after + 1);
                        if image {
                            self.hide();
                        } else {
                            let start = index + 1;
                            self.span(
                                text.get(start..index + close)?,
                                start,
                                link.unwrap_or(after),
                                false,
                            )?;
                            if link.is_none() {
                                self.plain(" ", after);
                            }
                        }
                        index = next;
                        continue;
                    }
                }
            }
            if !literal && rest.starts_with('`') {
                let ticks = tick_count(rest);
                let start = index + ticks;
                match closing_ticks(text, start, ticks, finished)? {
                    Closing::Wait => return Some((end, false)),
                    Closing::Missing => index = start,
                    Closing::Found(close, line_end) => {
                        index = close + ticks;
                        end = end.max(line_end);
                        if self.options.inline {
                            self.span(text.get(start..close)?, start, index, true)?;
                        } else {
                            self.hide();
                        }
                    }
                }
                continue;
            }
            let ch = rest.chars().next()?;
            if !literal && matches!(ch, '*' | '_' | '~') && !rest.starts_with("~/") {
                index += ch.len_utf8();
                continue;
            }
            let url = rest
                .get(..7)
                .is_some_and(|s| s.eq_ignore_ascii_case("http://"))
                || rest
                    .get(..8)
                    .is_some_and(|s| s.eq_ignore_ascii_case("https://"));
            if url || !self.options.paths && is_path_start(text, index, end, literal) {
                let stop = rest
                    .find(|c: char| c.is_whitespace() || !literal && c == '`')
                    .unwrap_or(rest.len());
                let raw = rest.get(..stop)?;
                if url && self.options.urls {
                    self.plain(raw, index);
                } else {
                    self.hide();
                    let (token, punctuation) = split_trailing_punctuation(raw);
                    self.plain(punctuation, index + token.len());
                }
                index += stop;
                continue;
            }
            index += ch.len_utf8();
            self.push(ch, index);
        }
        Some((end, finished || end < text.len()))
    }
}

enum Closing {
    Wait,
    Missing,
    Found(usize, usize),
}

fn tick_count(value: &str) -> usize {
    value.bytes().take_while(|byte| *byte == b'`').count()
}

// A newline alone does not finalize inline code. Wait for an exact-length
// delimiter, a paragraph/block boundary, or the end of the stream.
fn closing_ticks(text: &str, mut index: usize, ticks: usize, finished: bool) -> Option<Closing> {
    let mut first = true;
    loop {
        let line = text.get(index..)?.split('\n').next()?;
        let end = index + line.len();
        if !first && (line.trim().is_empty() || is_fence(line.trim_start())) {
            if !finished && end == text.len() {
                return Some(Closing::Wait);
            }
            return Some(Closing::Missing);
        }
        while let Some(relative) = text.get(index..end)?.find('`') {
            index += relative;
            let run = tick_count(text.get(index..end)?);
            if run == ticks {
                if !finished && index + run == text.len() {
                    return Some(Closing::Wait);
                }
                return Some(Closing::Found(index, end));
            }
            index += run;
        }
        if end == text.len() {
            return Some(if finished {
                Closing::Missing
            } else {
                Closing::Wait
            });
        }
        first = false;
        index = end + 1;
    }
}

// A failed forward search for every `[x](` would repeatedly scan the entire
// remaining line. Pair parentheses once, in reverse order, on the first link.
#[derive(Default)]
struct Destinations {
    end: usize,
    pairs: Vec<(usize, usize)>,
}
impl Destinations {
    fn lookup(&mut self, text: &str, open: usize, end: usize) -> Option<usize> {
        if self.end != end {
            self.end = end;
            self.pairs.clear();
            let mut closes = Vec::new();
            for (relative, byte) in text.get(open..end)?.bytes().enumerate().rev() {
                match byte {
                    b')' => closes.push(open + relative + 1),
                    b'(' => {
                        if let Some(close) = closes.pop() {
                            self.pairs.push((open + relative, close));
                        }
                    }
                    _ => {}
                }
            }
        }
        while self.pairs.last().is_some_and(|(start, _)| *start < open) {
            self.pairs.pop();
        }
        self.pairs
            .last()
            .filter(|(start, _)| *start == open)
            .map(|(_, close)| *close)
    }
}

fn is_path_start(text: &str, index: usize, end: usize, literal: bool) -> bool {
    let value = text.get(index..end).unwrap_or_default();
    let character = value.chars().next().unwrap_or('\0');
    let boundary = index == 0
        || text
            .get(..index)
            .and_then(|prefix| prefix.chars().next_back())
            .is_some_and(|ch| {
                ch.is_whitespace()
                    || matches!(ch, '(' | '[' | '`')
                    || !literal && matches!(ch, '*' | '_' | '~')
            });
    if character.is_whitespace() || !boundary {
        return false;
    }
    // A following code span or link destination is not part of this word.
    let token = value
        .split(|ch: char| ch.is_whitespace() || !literal && matches!(ch, '`' | '['))
        .next()
        .unwrap_or_default();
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
