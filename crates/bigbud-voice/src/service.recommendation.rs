use crate::artifacts::ARTIFACTS;
#[cfg(test)]
use crate::catalog::discovery;
use crate::catalog::discovery::FoundArtifact;
use crate::catalog::{Artifact, Metadata};
use std::collections::HashMap;

pub(super) fn ranked_models(
    language: &str,
    found: &HashMap<&'static str, FoundArtifact>,
) -> Vec<&'static str> {
    ranked_models_in(ARTIFACTS, language, found)
}

fn ranked_models_in(
    artifacts: &[Artifact],
    language: &str,
    found: &HashMap<&'static str, FoundArtifact>,
) -> Vec<&'static str> {
    let normalized = language.to_ascii_lowercase();
    let ranking_language = if normalized == "nb" {
        "no"
    } else {
        normalized.as_str()
    };
    let mut candidates = artifacts
        .iter()
        .filter(|artifact| !artifact.is_detector())
        .filter(|artifact| supports(&artifact.metadata, &normalized))
        .collect::<Vec<_>>();
    candidates.sort_by_key(|artifact| {
        (
            !found.contains_key(artifact.id),
            artifact.metadata.rank(ranking_language),
        )
    });
    candidates.into_iter().map(|artifact| artifact.id).collect()
}

fn supports(profile: &Metadata, language: &str) -> bool {
    if language == "auto" {
        return profile.auto;
    }
    let base = language.split_once('-').map_or(language, |(base, _)| base);
    let base = if base.eq_ignore_ascii_case("nb") {
        "no"
    } else {
        base
    };
    profile.languages.contains(&"*")
        || profile.languages.iter().any(|supported| {
            supported.eq_ignore_ascii_case(language) || supported.eq_ignore_ascii_case(base)
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::{HintProfile, LanguageRank, Metadata};
    use std::path::PathBuf;

    fn recommend(
        language: &str,
        found: &HashMap<&'static str, FoundArtifact>,
    ) -> Option<&'static str> {
        super::ranked_models(language, found).first().copied()
    }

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

    #[test]
    fn inert_compatible_fixture_uses_catalogue_rank_metadata_and_hint_path() {
        let fixture = Artifact {
            id: "fixture-compatible",
            repository: "example/fixture",
            revision: "0123456789012345678901234567890123456789",
            filename: "fixture.gguf",
            bytes: 42,
            sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            architecture: "whisper",
            variant: "fixture-v1",
            metadata: Metadata {
                engine_id: "transcribe-cpp-0.6.0",
                name: "Fixture recognizer",
                languages: &["en-NG"],
                live: false,
                license: "MIT",
                hint: HintProfile::Whisper,
                auto: false,
                ranking: crate::catalog::Ranking {
                    default: 10,
                    regional: &[LanguageRank {
                        language: "en-NG",
                        rank: 0,
                    }],
                },
            },
        };
        let mut artifacts = ARTIFACTS.to_vec();
        artifacts.push(fixture.clone());
        crate::catalog::validate_catalog(&artifacts).expect("fixture catalogue should validate");
        let mut malformed = artifacts.clone();
        malformed
            .iter_mut()
            .find(|artifact| artifact.is_detector())
            .unwrap()
            .variant = "silero-vad-v7";
        assert!(crate::catalog::validate_catalog(&malformed).is_err());
        let ranked = ranked_models_in(&artifacts, "en-NG", &HashMap::new());
        let fixture_rank = ranked
            .iter()
            .position(|id| *id == "fixture-compatible")
            .expect("compatible fixture should be recommended");
        let base_rank = ranked
            .iter()
            .position(|id| *id == "parakeet-v2")
            .expect("base-language artifact should be recommended");
        assert!(fixture_rank < base_rank, "exact locale should rank first");

        let description = discovery::model_description_in(&artifacts, "fixture-compatible");
        assert_eq!(
            description,
            ("Fixture recognizer", &["en-NG"][..], false, "MIT")
        );
        let metadata = discovery::metadata(&fixture, None);
        assert_eq!(metadata["name"], description.0);
        assert_eq!(metadata["languages"], serde_json::json!(["en-NG"]));
        assert_eq!(
            discovery::language_hint_in(&artifacts, "fixture-compatible", "fil-PH"),
            Some("tl".to_owned()),
        );
    }
}
