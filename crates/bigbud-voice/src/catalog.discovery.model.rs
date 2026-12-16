pub(crate) fn language_hint(id: &str, language: &str) -> Option<String> {
    if language.eq_ignore_ascii_case("auto") {
        return None;
    }
    let normalized = language.split_once('-').map_or_else(
        || language.to_ascii_lowercase(),
        |(base, _)| base.to_ascii_lowercase(),
    );
    let hint = match id {
        "parakeet-v2"
        | "parakeet-unified-english"
        | "qwen"
        | "qwen-1-7b"
        | "qwencleo"
        | "cohere"
        | "cohere-2"
        | "cohere-2-nano"
        | "ivrit-whisper"
        | "nb-whisper-medium"
        | "kb-whisper-medium" => normalized.as_str(),
        "whisper" => match normalized.as_str() {
            "fil" => "tl",
            "nb" => "no",
            _ => normalized.as_str(),
        },
        "nemotron-3-5-asr" => match normalized.as_str() {
            "en" => "en-US",
            "es" => "es-ES",
            "fr" => "fr-FR",
            "de" => "de-DE",
            "it" => "it-IT",
            "pt" => "pt-BR",
            "nl" => "nl-NL",
            "tr" => "tr-TR",
            "ru" => "ru-RU",
            "uk" => "uk-UA",
            "pl" => "pl-PL",
            "cs" => "cs-CZ",
            "sk" => "sk-SK",
            "bg" => "bg-BG",
            "hr" => "hr-HR",
            "ro" => "ro-RO",
            "hu" => "hu-HU",
            "sv" => "sv-SE",
            "da" => "da-DK",
            "fi" => "fi-FI",
            "et" => "et-EE",
            "ar" => "ar-AR",
            "hi" => "hi-IN",
            "ja" => "ja-JP",
            "ko" => "ko-KR",
            "zh" => "zh-CN",
            "vi" => "vi-VN",
            _ => return None,
        },
        _ => return None,
    };
    if id.starts_with("qwen") && normalized == "zh" {
        None
    } else {
        Some(hint.to_owned())
    }
}

pub fn model_description(id: &str) -> (&'static str, &'static [&'static str], bool, &'static str) {
    match id {
        "parakeet-v2" => ("Parakeet v2", &["en"], false, "CC-BY-4.0"),
        "parakeet-unified-english" => (
            "Parakeet Unified English",
            &["en"],
            true,
            "NVIDIA Open Model License",
        ),
        "parakeet-v3" => (
            "Parakeet v3",
            &[
                "bg", "hr", "cs", "da", "nl", "en", "et", "fi", "fr", "de", "el", "hu", "it", "lv",
                "lt", "mt", "pl", "pt", "ro", "ru", "sk", "sl", "es", "sv", "uk",
            ],
            false,
            "CC-BY-4.0",
        ),
        "tok234-mini" | "tok234" => (
            if id == "tok234-mini" {
                "Tok234 Mini"
            } else {
                "Tok234"
            },
            &["en-NG", "en", "pcm", "ha", "ig", "yo"],
            id == "tok234-mini",
            "CC BY-NC-SA 4.0 (non-commercial use only)",
        ),
        "whisper" => ("Whisper large-v3-turbo", &["*"], false, "MIT"),
        "qwen" | "qwen-1-7b" => (
            if id == "qwen" {
                "Qwen3-ASR 0.6B"
            } else {
                "Qwen3-ASR 1.7B"
            },
            &[
                "zh", "en", "yue", "ar", "de", "fr", "es", "pt", "id", "it", "ko", "ru", "th",
                "vi", "ja", "tr", "hi", "ms", "nl", "sv", "da", "fi", "pl", "cs", "fil", "fa",
                "el", "ro", "hu", "mk",
            ],
            false,
            "Apache-2.0",
        ),
        "nemotron-3-5-asr" => (
            "Nemotron 3.5 ASR Streaming 0.6B",
            &[
                "en", "es", "fr", "de", "it", "pt", "nl", "tr", "ru", "uk", "pl", "cs", "sk", "bg",
                "hr", "ro", "hu", "sv", "da", "fi", "et", "ar", "hi", "ja", "ko", "zh", "vi",
            ],
            true,
            "OpenMDW-1.1",
        ),
        "cohere" | "cohere-2" | "cohere-2-nano" => (
            match id {
                "cohere-2" => "Cohere Transcribe 2",
                "cohere-2-nano" => "Cohere Transcribe 2 Nano",
                _ => "Cohere Transcribe",
            },
            &[
                "en", "fr", "de", "es", "it", "pt", "nl", "pl", "el", "ar", "ja", "zh", "vi", "ko",
            ],
            false,
            "Apache-2.0",
        ),
        "qwencleo" => ("QwenCleo-ASR 1.7B", &["ar"], false, "Apache-2.0"),
        "granite-speech-5" => (
            "Granite Speech 5.0",
            &["en", "fr", "de", "es", "pt", "it", "ja"],
            false,
            "Apache-2.0",
        ),
        "gigaam-v3-e2e-rnnt" => ("GigaAM v3", &["ru"], false, "MIT"),
        "ivrit-whisper" => (
            "ivrit.ai Whisper large-v3-turbo",
            &["he"],
            false,
            "Apache-2.0",
        ),
        "nb-whisper-medium" => ("NB-Whisper Medium", &["no"], false, "Apache-2.0"),
        "kb-whisper-medium" => ("KB-Whisper Medium", &["sv"], false, "Apache-2.0"),
        "parakeet-ultra" | "orukeet" => (
            if id == "orukeet" {
                "Orukeet"
            } else {
                "Parakeet Ultra"
            },
            &[
                "bg", "hr", "cs", "da", "nl", "en", "et", "fi", "fr", "de", "el", "hu", "it", "lv",
                "lt", "mt", "pl", "pt", "ro", "ru", "sk", "sl", "es", "sv", "uk",
            ],
            false,
            match id {
                "orukeet" => "CC-BY-SA-4.0",
                _ => "CC-BY-4.0",
            },
        ),
        "underdog-bark-3-pro" => ("Underdog Bark 3.0 Pro", &["en"], false, "CC-BY-4.0"),
        "underdog-bark-3-clean" => ("Underdog Bark 3.0 Clean", &["en"], false, "CC-BY-4.0"),
        "speech-detector" => ("Silero speech detector v6.2", &[], false, "MIT"),
        _ => ("Unknown voice artifact", &[], false, "Unknown"),
    }
}
