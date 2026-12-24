//! Small, build-time pronunciation overrides. Never edit a signed model pack.
use std::{borrow::Cow, collections::HashMap, sync::LazyLock};

type Dictionary = HashMap<&'static str, &'static str>;
const TECHNICAL_SOURCE: &str = include_str!("pronunciation.technical.md");
const ENGLISH_SOURCE: &str = include_str!("pronunciation.english.md");

pub(super) fn phonemes(value: &str) -> Option<&str> {
    let body = value.strip_prefix('/')?.strip_suffix('/')?;
    (!body.trim().is_empty() && body.chars().all(|c| c.is_alphabetic() || c == ' ')).then_some(body)
}

// Only designated blocks contain data. Documentation can include examples with '='.
fn dictionary(source: &'static str) -> Result<Dictionary, usize> {
    let mut entries = Dictionary::new();
    let mut opening = None;
    for (index, line) in source.lines().enumerate() {
        let line = line.trim();
        if opening.is_none() {
            if line == "```pronunciation" {
                opening = Some(index + 1);
            }
            continue;
        }
        if line == "```" {
            opening = None;
            continue;
        }
        if line.is_empty() {
            continue;
        }
        let (term, spoken) = line.split_once('=').ok_or(index + 1)?;
        let (term, spoken) = (term.trim(), spoken.trim());
        if term.is_empty()
            || !term.chars().all(|c| c.is_ascii_alphanumeric())
            || spoken.is_empty()
            || (!spoken.chars().all(|c| c.is_ascii_alphabetic() || c == ' ')
                && phonemes(spoken).is_none())
            || entries.insert(term, spoken).is_some()
        {
            return Err(index + 1);
        }
    }
    if let Some(line) = opening {
        return Err(line);
    }
    Ok(entries)
}
static TERMS: LazyLock<Dictionary> =
    LazyLock::new(|| dictionary(TECHNICAL_SOURCE).unwrap_or_default());
pub(super) static ENGLISH: LazyLock<Dictionary> =
    LazyLock::new(|| dictionary(ENGLISH_SOURCE).unwrap_or_default());

#[cfg(test)]
pub(super) fn terms() -> impl Iterator<Item = &'static str> {
    TERMS.keys().chain(ENGLISH.keys()).copied()
}

pub(super) fn expand(text: &str) -> Cow<'_, str> {
    let mut result = String::new();
    let mut start = 0;
    for (offset, word) in words(text) {
        // Match a unit before the neural identifier splitter can break GHz into G + Hz.
        let suffix = word.trim_start_matches(|c: char| c.is_ascii_digit());
        let attached = if suffix.len() < word.len()
            && matches!(suffix, "KB" | "MB" | "GB" | "TB" | "kHz" | "MHz" | "GHz")
        {
            TERMS.get(suffix)
        } else {
            None
        };
        let replacement = attached.or_else(|| {
            TERMS
                .get(word)
                .or_else(|| TERMS.get(word.to_ascii_lowercase().as_str()))
        });
        if let Some(value) = replacement {
            let prefix_end = if attached.is_some() {
                offset + word.len() - suffix.len()
            } else {
                offset
            };
            let Some(prefix) = text.get(start..prefix_end) else {
                return Cow::Borrowed(text);
            };
            result.push_str(prefix);
            if attached.is_some() {
                result.push(' ');
            }
            result.push_str(value);
            start = offset + word.len();
        }
    }
    if start == 0 {
        return Cow::Borrowed(text);
    }
    result.push_str(text.get(start..).unwrap_or_default());
    Cow::Owned(result)
}

// Keep identifiers and contractions whole until the model has tried its own entry.
pub(super) fn words(text: &str) -> impl Iterator<Item = (usize, &str)> {
    let mut offset = 0;
    text.split_inclusive(|c: char| !c.is_alphanumeric() && !matches!(c, '\'' | '’'))
        .filter_map(move |part| {
            let start = offset;
            offset += part.len();
            let word = part.trim_matches(|c: char| !c.is_alphanumeric());
            if word.is_empty() {
                return None;
            }
            Some((start + part.find(word)?, word))
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn attached_units_preserve_the_number_and_respect_case() {
        assert_eq!(
            expand("3GHz 44kHz 100MHz 16GB 2.5MB 1mb"),
            "3 gig a hertz 44 kilo hertz 100 mega hertz 16 gig a byte 2.5 mega byte 1mb"
        );
    }
    #[test]
    fn overrides_are_whole_words_only() {
        assert_eq!(
            expand("123github 2CLI 4JSON 1TB"),
            "123github 2CLI 4JSON 1 terra byte"
        );
        assert_eq!(
            expand("OpenCode, CLI and TypeScript (hs)."),
            "open code, C L I and type script (H S)."
        );
        assert_eq!(
            expand("clip client's ‘CLI’ cliché"),
            "clip client's ‘C L I’ cliché"
        );
        assert!(matches!(expand("This stays unchanged."), Cow::Borrowed(_)));
    }
    #[test]
    fn embedded_dictionaries_are_valid_and_nonempty() {
        for source in [TECHNICAL_SOURCE, ENGLISH_SOURCE] {
            let entries = dictionary(source).expect("invalid pronunciation at line");
            assert!(!entries.is_empty());
        }
        assert!(TERMS.values().all(|v| phonemes(v).is_none()));
        assert!(ENGLISH.keys().all(|key| **key == key.to_ascii_lowercase()));
    }

    #[test]
    fn ignores_prose_and_examples_and_combines_sections() {
        let source = "term = example\n```text\nfake = ignored\n```\n```pronunciation\nAI = A I\n```\n## Next\n```pronunciation\ncli = C L I\n```";
        assert_eq!(
            dictionary(source).unwrap(),
            Dictionary::from([("AI", "A I"), ("cli", "C L I")])
        );
    }

    #[test]
    fn rejects_duplicates_malformed_entries_and_unclosed_blocks() {
        assert_eq!(
            dictionary("```pronunciation\na = b\n```\n```pronunciation\na = c\n```"),
            Err(5)
        );
        assert_eq!(dictionary("```pronunciation\nno mapping\n```"), Err(2));
        assert_eq!(dictionary("```pronunciation\na = b"), Err(1));
        for invalid in [
            "```pronunciation\na = //\n```",
            "```pronunciation\na = /x1/\n```",
            "```pronunciation\na = /x\n```",
        ] {
            assert_eq!(dictionary(invalid), Err(2));
        }
    }
}
