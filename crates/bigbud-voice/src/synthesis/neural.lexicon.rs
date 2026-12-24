//! Index the verified pack once. A sorted u32 offset per word replaces sherpa's
//! second, allocation-heavy lexicon and lets us resolve misses before generation.
use super::super::pronunciation::{ENGLISH, expand, phonemes, words};
use super::{Result, Unavailable};
use std::{collections::HashSet, fs, path::Path};

pub(super) struct Lexicon {
    data: String,
    offsets: Vec<u32>,
    alphabet: HashSet<char>,
    #[cfg(test)]
    spelled: std::cell::Cell<bool>,
}

fn entry(data: &str, offset: u32) -> (&str, &str) {
    let line = data
        .get(offset as usize..)
        .and_then(|s| s.lines().next())
        .unwrap_or_default();
    line.split_once(" || ")
        .or_else(|| line.split_once(' '))
        .unwrap_or_default()
}

impl Lexicon {
    pub(super) fn load(dir: &Path) -> Result<Self> {
        let data = fs::read_to_string(dir.join("lexicon.txt")).map_err(|_| Unavailable)?;
        let tokens = fs::read_to_string(dir.join("tokens.txt")).map_err(|_| Unavailable)?;
        Self::new(data, &tokens)
    }
    fn new(data: String, tokens: &str) -> Result<Self> {
        let alphabet = tokens
            .lines()
            .filter_map(|line| line.rsplit_once(' ')?.0.chars().next())
            .collect();
        let mut keys = Vec::new();
        let mut start = 0;
        for line in data.split_inclusive('\n') {
            let offset = u32::try_from(start).map_err(|_| Unavailable)?;
            start += line.len();
            let (word, phones) = entry(&data, offset);
            if !word.is_empty() && !word.contains(' ') && !phones.is_empty() {
                keys.push((word, offset));
            }
        }
        // Cache the borrowed keys only while sorting; avoid rescanning long IPA lines
        // for every comparison, and keep only the compact offsets at runtime.
        keys.sort_unstable();
        let offsets: Vec<_> = keys.into_iter().map(|(_, offset)| offset).collect();
        if offsets.is_empty() {
            return Err(Unavailable);
        }
        Ok(Self {
            data,
            offsets,
            alphabet,
            #[cfg(test)]
            spelled: std::cell::Cell::new(false),
        })
    }
    fn lookup(&self, word: &str) -> Option<String> {
        let i = self
            .offsets
            .binary_search_by(|&offset| entry(&self.data, offset).0.cmp(word))
            .ok()?;
        let phones = entry(&self.data, *self.offsets.get(i)?).1;
        let value: String = phones.chars().filter(|ch| !ch.is_whitespace()).collect();
        (!value.is_empty() && value.chars().all(|c| self.alphabet.contains(&c))).then_some(value)
    }
    fn verb_base(&self, stem: &str) -> Option<String> {
        // Short ambiguous stems such as cod/code and us/use normally double
        // the final consonant before -ed/-ing if the shorter base is intended.
        let mut tail = stem.chars().rev();
        let last = tail.next()?;
        let previous = tail.next()?;
        let vowel = |c| matches!(c, 'a' | 'e' | 'i' | 'o' | 'u');
        let short = stem.len() <= 3
            && vowel(previous)
            && !vowel(last)
            && !matches!(last, 'w' | 'x' | 'y')
            && tail.next().is_none_or(|c| !vowel(c));
        let silent_e = || self.lookup(&format!("{stem}e"));
        if short {
            return silent_e().or_else(|| self.lookup(stem));
        }
        self.lookup(stem).or_else(silent_e).or_else(|| {
            if last != previous || vowel(last) {
                return None;
            }
            self.lookup(stem.strip_suffix(last)?)
        })
    }
    fn inflected(&self, word: &str) -> Option<String> {
        if word.len() < 3 {
            return None;
        }
        // Prefer an attested base over blind suffix replacement.
        for suffix in ["ies", "'s", "s", "es", "ed", "ing"] {
            let Some(stem) = word.strip_suffix(suffix) else {
                continue;
            };
            if stem.len() < 2 {
                continue;
            }
            let base = match suffix {
                "ies" => self.lookup(&format!("{stem}y")),
                "ed" | "ing" => self.verb_base(stem),
                _ => self.lookup(stem),
            };
            let Some(mut phones) = base else {
                continue;
            };
            let last = phones.chars().next_back()?;
            let ending = match (suffix, last) {
                ("ing", _) => "ɪŋ",
                ("ed", 'd' | 't') => "ɪd",
                ("ed", 'p' | 'k' | 's' | 'ʃ' | 'ʧ' | 'f' | 'θ') => "t",
                ("ed", _) => "d",
                (_, 's' | 'z' | 'ʃ' | 'ʒ' | 'ʧ' | 'ʤ') => "ɪz",
                (_, 'p' | 't' | 'k' | 'f' | 'θ') => "s",
                _ => "z",
            };
            if !ending.chars().all(|c| self.alphabet.contains(&c)) {
                continue;
            }
            phones.push_str(ending);
            return Some(phones);
        }
        None
    }
    fn known(&self, key: &str) -> Option<String> {
        self.lookup(key).or_else(|| self.inflected(key))
    }
    #[cfg(test)]
    pub(super) fn resolves_without_spelling(&self, word: &str) -> bool {
        self.spelled.set(false);
        self.encode(word).is_ok_and(|phones| !phones.is_empty()) && !self.spelled.get()
    }
    fn part(&self, word: &str, out: &mut Vec<String>) -> Result<()> {
        let key = word.to_lowercase().replace('’', "'");
        let key = if key.is_ascii() {
            key
        } else {
            key.chars().map(fold_accent).collect()
        };
        if let Some(phones) = self.known(&key) {
            out.push(phones);
            return Ok(());
        }
        if let Some(alias) = ENGLISH.get(key.as_str()) {
            if let Some(sounds) = phonemes(alias) {
                // IPA is pack-specific: never pass a partially supported word.
                if sounds.chars().all(|c| self.alphabet.contains(&c)) {
                    out.push(sounds.to_owned());
                    return Ok(());
                }
            } else if let Some(sounds) = alias
                .split_whitespace()
                .map(|token| self.known(&token.to_ascii_lowercase()))
                .collect::<Option<Vec<_>>>()
            {
                out.extend(sounds);
                return Ok(());
            }
        }
        #[cfg(test)]
        self.spelled.set(true);
        for ch in key.chars().filter(|c| c.is_alphanumeric()) {
            if ch.is_ascii() {
                out.push(self.letter(ch)?);
            } else {
                // The packs are English-only. Preserve an unrepresentable symbol
                // by spelling its Unicode identifier instead of losing the phrase.
                for letter in format!("u{:04x}", ch as u32).chars() {
                    out.push(self.letter(letter)?);
                }
            }
        }
        Ok(())
    }
    fn letter(&self, ch: char) -> Result<String> {
        if let Some(digit) = ch.to_digit(10) {
            let name = [
                "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
            ]
            .get(digit as usize)
            .ok_or(Unavailable)?;
            return self.lookup(name).ok_or(Unavailable);
        }
        self.lookup(&ch.to_string()).ok_or(Unavailable)
    }
    fn component(&self, part: &str, out: &mut Vec<String>) -> Result<()> {
        for word in expand(part).split_whitespace() {
            self.part(word, out)?;
        }
        Ok(())
    }
    fn word(&self, word: &str, out: &mut Vec<String>) -> Result<()> {
        if !word.chars().any(|c| c.is_ascii_digit())
            && let Some(phones) = self.lookup(&word.to_lowercase())
        {
            out.push(phones);
            return Ok(());
        }
        let mut start = 0;
        let mut previous = None;
        let mut chars = word.char_indices().peekable();
        while let Some((i, c)) = chars.next() {
            if previous.is_some_and(|p: char| {
                (p.is_lowercase() && c.is_uppercase())
                    || p.is_ascii_digit() != c.is_ascii_digit()
                    || (p.is_uppercase()
                        && c.is_uppercase()
                        && chars.peek().is_some_and(|(_, next)| next.is_lowercase()))
            }) {
                let part = word.get(start..i).ok_or(Unavailable)?;
                if start == 0 && part.eq_ignore_ascii_case("v") && c.is_ascii_digit() {
                    self.part("version", out)?;
                } else {
                    self.component(part, out)?;
                }
                start = i;
            }
            previous = Some(c);
        }
        if start == 0 {
            self.part(word, out)
        } else {
            self.component(word.get(start..).ok_or(Unavailable)?, out)
        }
    }
    pub(super) fn encode(&self, text: &str) -> Result<Vec<i32>> {
        let text = expand(text);
        let mut parts = Vec::new();
        let mut end = 0;
        for (i, word) in words(&text) {
            let separator = text.get(end..i).ok_or(Unavailable)?;
            if separator == "."
                && word.starts_with(|c: char| c.is_ascii_digit())
                && text
                    .get(..end)
                    .and_then(|s| s.chars().next_back())
                    .is_some_and(|c| c.is_ascii_digit())
            {
                self.part("point", &mut parts)?;
            } else {
                self.separator(&mut parts, separator)?;
            }
            self.word(word, &mut parts)?;
            end = i + word.len();
        }
        self.separator(&mut parts, text.get(end..).ok_or(Unavailable)?)?;
        let phonemes = parts.join(" ");
        if !phonemes.chars().all(|c| self.alphabet.contains(&c)) {
            return Err(Unavailable);
        }
        Ok(phonemes.chars().map(|c| c as i32).collect())
    }
    fn separator(&self, parts: &mut Vec<String>, separator: &str) -> Result<()> {
        if separator.trim() == "--" {
            self.part("double", parts)?;
            self.part("dash", parts)?;
            return Ok(());
        }
        for ch in separator.chars() {
            match ch {
                '/' => self.part("slash", parts)?,
                '_' => self.part("underscore", parts)?,
                '+' => self.part("plus", parts)?,
                '@' => self.part("at", parts)?,
                '%' => self.part("percent", parts)?,
                '&' => self.part("and", parts)?,
                '=' => self.part("equal", parts)?,
                '#' => self.part("hash", parts)?,
                '.' | ',' | '!' | '?' | ';' | ':' => {
                    if let Some(last) = parts.last_mut()
                        && !last.ends_with(['.', ',', '!', '?', ';', ':'])
                    {
                        if self.alphabet.contains(&ch) {
                            last.push(ch);
                        } else if self.alphabet.contains(&',') {
                            last.push(',');
                        }
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }
}
fn fold_accent(c: char) -> char {
    match c {
        'à' | 'á' | 'â' | 'ä' | 'ã' | 'å' => 'a',
        'ç' => 'c',
        'è' | 'é' | 'ê' | 'ë' => 'e',
        'ì' | 'í' | 'î' | 'ï' => 'i',
        'ñ' => 'n',
        'ò' | 'ó' | 'ô' | 'ö' | 'õ' | 'ø' => 'o',
        'ù' | 'ú' | 'û' | 'ü' => 'u',
        'ý' | 'ÿ' => 'y',
        _ => c,
    }
}

// Stay below the smaller model’s token limit, even after spelling long
// identifiers. Feed complete words in order without losing the source cursor.
pub(super) fn chunks(mut phones: &[i32]) -> impl Iterator<Item = &[i32]> {
    std::iter::from_fn(move || {
        if phones.is_empty() {
            return None;
        }
        if phones.len() <= 350 {
            return Some(std::mem::take(&mut phones));
        }
        let count = phones
            .get(..350)
            .and_then(|part| part.iter().rposition(|&c| c == 32))
            .filter(|&n| n > 0)
            .unwrap_or(phones.len().min(350));
        let (part, remaining) = phones.split_at(count);
        phones = remaining.strip_prefix(&[32]).unwrap_or(remaining);
        Some(part)
    })
}
#[cfg(test)]
#[path = "neural.lexicon.test.rs"]
mod tests;
