//! Small, build-time pronunciation overrides. Never edit a signed model pack.
use std::{borrow::Cow, collections::HashMap, sync::LazyLock};

type Dictionary = HashMap<&'static str, &'static str>;
const TECHNICAL_SOURCE: &str = include_str!("pronunciation.technical.md");
const ENGLISH_SOURCE: &str = include_str!("pronunciation.english.md");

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
            || !spoken.chars().all(|c| c.is_ascii_alphabetic() || c == ' ')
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

pub(super) fn expand(text: &str) -> Cow<'_, str> {
    let mut result = String::new();
    let mut start = 0;
    for (offset, word) in words(text) {
        let replacement = TERMS
            .get(word)
            .or_else(|| TERMS.get(word.to_ascii_lowercase().as_str()));
        if let Some(value) = replacement {
            let Some(prefix) = text.get(start..offset) else {
                return Cow::Borrowed(text);
            };
            result.push_str(prefix);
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
    fn overrides_are_whole_words_only() {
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
    }
}
