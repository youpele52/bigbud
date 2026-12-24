use serde_json::Value;

pub(super) fn resolve(voices: &[Value], language: &str) -> Option<String> {
    let locale = language.replace('_', "-");
    #[cfg(target_os = "macos")]
    let preferred = {
        use objc2_avf_audio::AVSpeechSynthesisVoice;
        use objc2_foundation::NSString;
        let code = NSString::from_str(&locale);
        // SAFETY: The language string and retained voice stay on this thread.
        unsafe {
            AVSpeechSynthesisVoice::voiceWithLanguage(Some(&code))
                .map(|v| v.identifier().to_string())
        }
    };
    #[cfg(not(target_os = "macos"))]
    let preferred = voices
        .iter()
        .find(|v| v["preferred"] == true)
        .and_then(|v| v["id"].as_str())
        .map(str::to_owned);
    select(voices, preferred.as_deref(), &locale).map(str::to_owned)
}

// A platform preference is only a hint: the ID must still be installed,
// eligible and in the requested language. A regional fallback needs consent.
fn select<'a>(voices: &'a [Value], preferred: Option<&str>, locale: &str) -> Option<&'a str> {
    let base = locale.split('-').next()?;
    voices
        .iter()
        .filter_map(|voice| {
            let id = voice["id"].as_str()?;
            let language = voice["language"].as_str()?.replace('_', "-");
            if id.is_empty()
                || id.starts_with("neural:")
                || !language.split('-').next()?.eq_ignore_ascii_case(base)
            {
                return None;
            }
            let rank = if preferred == Some(id) {
                0
            } else if language.eq_ignore_ascii_case(locale) {
                1
            } else if base == locale {
                2
            } else {
                return None;
            };
            Some((rank, id))
        })
        .min_by_key(|(rank, _)| *rank)
        .map(|(_, id)| id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn requires_an_installed_matching_preference_before_exact_locale() {
        let voices = [
            json!({"id":"first","language":"en-GB"}),
            json!({"id":"exact","language":"en_US"}),
            json!({"id":"preferred","language":"en-US"}),
            json!({"id":"foreign","language":"fr"}),
        ];
        assert_eq!(
            select(&voices, Some("preferred"), "en-US"),
            Some("preferred")
        );
        for id in [Some("missing"), Some("foreign"), None] {
            assert_eq!(select(&voices, id, "EN-us"), Some("exact"));
        }
        assert_eq!(select(&voices, Some("preferred"), "de"), None);
        assert_eq!(select(&voices, None, "en-AU"), None);
        assert_eq!(select(&voices, None, "en"), Some("first"));
        assert_eq!(select(&voices, Some("first"), "en-US"), Some("first"));
    }
}
