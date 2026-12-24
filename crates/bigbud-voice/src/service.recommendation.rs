use crate::artifacts::ARTIFACTS;
use crate::catalog::discovery::{self, FoundArtifact};
use std::collections::HashMap;

pub(super) fn ranked_models(
    language: &str,
    found: &HashMap<&'static str, FoundArtifact>,
) -> Vec<&'static str> {
    let normalized = language.split_once('-').map_or_else(
        || language.to_ascii_lowercase(),
        |(base, _)| base.to_ascii_lowercase(),
    );
    let normalized = if normalized == "nb" {
        "no"
    } else {
        &normalized
    };
    let mut candidates = ARTIFACTS
        .iter()
        .map(|artifact| artifact.id)
        .filter(|id| *id != "speech-detector" && supports(id, normalized))
        .collect::<Vec<_>>();
    candidates.sort_by_key(|id| {
        let (_, languages, _, _) = discovery::model_description(id);
        let regional = language.contains('-')
            && languages
                .iter()
                .any(|tag| tag.eq_ignore_ascii_case(language));
        (
            !found.contains_key(id),
            !regional,
            preference(id, normalized),
        )
    });
    candidates
}

fn supports(id: &str, language: &str) -> bool {
    if language == "auto" {
        return matches!(
            id,
            "whisper"
                | "qwen"
                | "qwen-1-7b"
                | "cohere-2"
                | "cohere-2-nano"
                | "parakeet-v3"
                | "orukeet"
                | "parakeet-ultra"
                | "nemotron-3-5-asr"
                | "granite-speech-5"
                | "tok234-mini"
                | "tok234"
        );
    }
    let (_, languages, _, _) = discovery::model_description(id);
    languages.contains(&"*") || languages.contains(&language)
}

fn preference(id: &str, language: &str) -> usize {
    match (language, id) {
        ("pcm" | "ha" | "ig" | "yo", "tok234-mini") => 0,
        ("pcm" | "ha" | "ig" | "yo", "tok234") => 1,
        (_, "tok234-mini") => 21,
        (_, "tok234") => 22,
        ("en", "parakeet-unified-english") => 0,
        ("en", "parakeet-v2") => 1,
        ("en", "parakeet-v3") => 2,
        (_, "nb-whisper-medium") if language == "no" || language == "nb" => 0,
        (_, "kb-whisper-medium") if language == "sv" => 0,
        (_, "ivrit-whisper") if language == "he" => 0,
        (_, "gigaam-v3-e2e-rnnt") if language == "ru" => 0,
        (_, "qwencleo") if language == "ar" => 0,
        ("auto", "whisper") => 0,
        ("zh" | "ko" | "yue", "qwen") => 0,
        (_, "parakeet-v3") => 1,
        (_, "nemotron-3-5-asr") => 2,
        (_, "qwen") => 3,
        (_, "granite-speech-5") => 4,
        (_, "cohere-2") => 5,
        (_, "cohere-2-nano") => 6,
        (_, "whisper") => 20,
        _ => 10,
    }
}

#[cfg(test)]
mod tests {
    fn recommend(
        language: &str,
        found: &HashMap<&'static str, FoundArtifact>,
    ) -> Option<&'static str> {
        super::ranked_models(language, found).first().copied()
    }
    use crate::artifacts::ARTIFACTS;
    use crate::catalog::discovery::FoundArtifact;
    use std::collections::HashMap;
    use std::path::PathBuf;

    #[test]
    fn recommends_compatible_catalog_models_deterministically() {
        let empty = HashMap::new();
        assert_eq!(recommend("fr-FR", &empty), Some("parakeet-v3"));
        assert_eq!(recommend("auto", &empty), Some("whisper"));
        assert_eq!(recommend("zh", &empty), Some("qwen"));
        assert_eq!(recommend("en-US", &empty), Some("parakeet-unified-english"));
        assert_eq!(recommend("he", &empty), Some("ivrit-whisper"));
        assert_eq!(recommend("nb-NO", &empty), Some("nb-whisper-medium"));
    }

    #[test]
    fn prioritizes_tok234_for_nigerian_languages_only() {
        let empty = HashMap::new();
        for locale in ["en-NG", "EN-ng", "pcm", "pcm-NG", "ha", "ig-NG", "yo"] {
            let ranked = super::ranked_models(locale, &empty);
            assert!(ranked.starts_with(&["tok234-mini", "tok234"]), "{locale}");
        }
        for locale in ["en", "en-US", "auto"] {
            assert!(super::ranked_models(locale, &empty).ends_with(&["tok234-mini", "tok234"]));
        }
        assert!(
            !super::ranked_models("fr", &empty)
                .iter()
                .any(|id| id.starts_with("tok234"))
        );
    }

    #[test]
    fn prefers_compatible_installed_models_and_ignores_incompatible_ones() {
        let mut found = HashMap::new();
        let artifact = ARTIFACTS
            .iter()
            .find(|item| item.id == "parakeet-v2")
            .unwrap();
        found.insert(
            artifact.id,
            FoundArtifact {
                artifact,
                path: PathBuf::from("model.gguf"),
                external: false,
            },
        );
        assert_eq!(recommend("en", &found), Some("parakeet-v2"));

        let mut incompatible = HashMap::new();
        let artifact = ARTIFACTS
            .iter()
            .find(|item| item.id == "ivrit-whisper")
            .unwrap();
        incompatible.insert(
            artifact.id,
            FoundArtifact {
                artifact,
                path: PathBuf::from("model.gguf"),
                external: false,
            },
        );
        assert_eq!(
            recommend("en", &incompatible),
            Some("parakeet-unified-english")
        );
    }
}
