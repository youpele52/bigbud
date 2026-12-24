#[path = "cleanup.candidates.rs"]
pub(crate) mod candidates;

pub fn clean_final(text: &str, language: &str) -> String {
    if !language.eq_ignore_ascii_case("en") {
        return text.to_owned();
    }
    let cleaned = text
        .split('\n')
        .map(clean_line)
        .collect::<Vec<_>>()
        .join("\n");
    if cleaned.trim().is_empty() {
        text.to_owned()
    } else {
        cleaned
    }
}

fn clean_line(line: &str) -> String {
    if !line.is_ascii()
        || line.contains(['`', '"', '/', '\\', '@', '_', '=', '<', '>', '\'', '\t'])
        || line.contains("  ")
        || line.bytes().any(|b| b.is_ascii_digit())
    {
        return line.to_owned();
    }
    let words: Vec<_> = line.split_ascii_whitespace().collect();
    if words.len() < 2 {
        return line.to_owned();
    }
    let mut output: Vec<&str> = Vec::new();
    let mut removed = false;
    for (i, &word) in words.iter().enumerate() {
        let token = word.trim_end_matches(',');
        let hesitation = matches!(token, "um" | "Um" | "uh" | "Uh" | "erm" | "Erm")
            || (word.ends_with(',')
                && token
                    .to_ascii_lowercase()
                    .strip_prefix("hmm")
                    .is_some_and(|s| s.bytes().all(|c| c == b'm')));
        let literal = output.last().is_some_and(|w| {
            matches!(
                w.to_ascii_lowercase().as_str(),
                "word" | "say" | "type" | "spell" | "literal" | "called" | "write"
            )
        });
        if !hesitation || literal || i + 1 == words.len() {
            output.push(word);
            continue;
        }
        let Some(right) = words.get(i + 1..) else {
            return line.to_owned();
        };
        if output.last().is_some_and(|w| w.ends_with(',')) {
            let repeat = (2..=6).rev().find(|&n| {
                let Some(left) = output.get(output.len().saturating_sub(n)..) else {
                    return false;
                };
                left.len() == n
                    && right.len() > n
                    && left.iter().zip(right).all(|(a, b)| {
                        let a = a.trim_end_matches(',');
                        !matches!(
                            a.to_ascii_lowercase().as_str(),
                            "no" | "not" | "never" | "very"
                        ) && a.bytes().all(|c| c.is_ascii_alphabetic())
                            && a.eq_ignore_ascii_case(b)
                    })
            });
            if let Some(n) = repeat {
                output.truncate(output.len() - n);
            }
        }
        removed = true;
    }
    if !removed || output.is_empty() {
        return line.to_owned();
    }
    let mut value = output.join(" ");
    if line.starts_with(char::is_uppercase)
        && let Some(first) = value.get_mut(..1)
    {
        first.make_ascii_uppercase();
    }
    format!(
        "{}{}{}",
        if line.starts_with(' ') { " " } else { "" },
        value,
        if line.ends_with(' ') { " " } else { "" }
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn removes_fillers_and_restarts() {
        assert_eq!(clean_final("Um, open uh settings.", "en"), "Open settings.");
        assert_eq!(
            clean_final("Please open, hmm, please open the settings.", "en"),
            "Please open the settings."
        );
        assert_eq!(
            clean_final("Um, open\n\nuh settings.", "en"),
            "Open\n\nsettings."
        );
    }
    #[test]
    fn preserves_literals_and_meaning() {
        for s in [
            "Hmm.",
            "very very important",
            "I had had enough",
            "no, no",
            "use `foo foo`",
            "port 3000, not 3001",
            "type the word um",
            "type the word um here",
            "Go to /tmp/um",
            "\tUm, indented code",
            "um",
            "Say \"um\" again.",
        ] {
            assert_eq!(clean_final(s, "en"), s);
        }
        for lang in ["auto", "pt", "de"] {
            assert_eq!(clean_final("um, vamos", lang), "um, vamos");
        }
    }
}
