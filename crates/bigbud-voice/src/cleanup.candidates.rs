use serde_json::{Value, json};
use std::ops::Range;

// Only the second copy is removable. Never propose edits to technical or quoted text.
fn spans(text: &str) -> Vec<Range<usize>> {
    if text.len() > 8192
        || !text.is_ascii()
        || !text
            .bytes()
            .all(|c| c.is_ascii_alphabetic() || b" .,?!".contains(&c))
        || text.contains("  ")
    {
        return vec![];
    }
    let words: Vec<_> = text.split(' ').collect();
    let mut selected = Vec::new();
    let mut offset = 0;
    let mut consumed = 0;
    for (index, word) in words.iter().enumerate() {
        let start = offset;
        offset += word.len() + 1;
        if index < consumed || selected.len() >= 32 {
            continue;
        }
        let Some(tail) = words.get(index..) else {
            break;
        };
        for width in (2..=6).rev() {
            if width * 2 > tail.len() || width * 5 > words.len() {
                continue;
            }
            let (left, right) = tail.split_at(width);
            if !left.last().is_some_and(|word| word.ends_with(',')) {
                continue;
            }
            let exact = left.iter().zip(right).all(|(a, b)| {
                let a = a.trim_end_matches(',');
                !a.is_empty()
                    && a.bytes().all(|c| c.is_ascii_alphabetic())
                    && b.bytes().all(|c| c.is_ascii_lowercase())
                    && a.eq_ignore_ascii_case(b)
                    && !matches!(
                        b.to_owned(),
                        "never"
                            | "no"
                            | "not"
                            | "very"
                            | "repeat"
                            | "quote"
                            | "type"
                            | "say"
                            | "had"
                            | "that"
                    )
            });
            if !exact {
                continue;
            }
            let second = start + left.iter().map(|w| w.len() + 1).sum::<usize>();
            let len = right.iter().take(width).map(|w| w.len() + 1).sum::<usize>();
            selected.push(second - 2..second + len - 1);
            consumed = index + width * 2;
            break;
        }
    }
    selected
}

pub(crate) fn candidates(text: &str) -> Vec<Value> {
    spans(text)
        .iter()
        .enumerate()
        .map(|(id, r)| json!({"id":id,"start":r.start,"end":r.end}))
        .collect()
}

pub(crate) fn apply(text: &str, ids: &[Value]) -> Option<String> {
    if text.len() > 8192 || ids.len() > 32 {
        return None;
    }
    let spans = spans(text);
    let mut approved = Vec::new();
    for value in ids {
        let id = usize::try_from(value.as_u64()?).ok()?;
        if approved.contains(&id) || id >= spans.len() {
            return None;
        }
        approved.push(id);
    }
    let mut result = text.to_owned();
    approved.sort_unstable();
    for id in approved.into_iter().rev() {
        result.replace_range(spans.get(id)?.clone(), "");
    }
    if result.trim().is_empty()
        || result.split_whitespace().count() * 5 < text.split_whitespace().count() * 4
    {
        return None;
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn edits_only_repeated_phrases_and_rejects_bad_ids() {
        let input = "Please check the logs, the logs before we release the update.";
        assert_eq!(candidates(input), vec![json!({"id":0,"start":21,"end":31})]);
        assert_eq!(
            apply(input, &[json!(0)]).as_deref(),
            Some("Please check the logs before we release the update.")
        );
        for bad in [
            vec![json!(0), json!(0)],
            vec![json!(1)],
            vec![json!("0")],
            vec![json!(-1)],
        ] {
            assert_eq!(apply(input, &bad), None);
        }
    }
    #[test]
    fn avoids_sensitive_or_ambiguous_edits() {
        for input in [
            "no no very very important",
            "Please check the logs the logs before we release the update.",
            "do not do not ever remove the old backup files",
            "open /tmp/logs and check the logs the logs before we release the update.",
            "A short a short sentence.",
            "école école",
        ] {
            assert!(candidates(input).is_empty());
        }
    }
}
