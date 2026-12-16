use super::*;
use crate::artifacts::ARTIFACTS;
use crate::catalog::profile::valid_language_tag;

#[test]
fn catalogue_pins_and_metadata_are_valid_without_a_fixed_entry_count() {
    validate_catalog(ARTIFACTS).expect("catalogue records should validate");
    assert_eq!(
        ARTIFACTS.iter().filter(|entry| entry.is_detector()).count(),
        1
    );
    assert!(
        ARTIFACTS
            .iter()
            .all(|entry| entry.engine_id() == "transcribe-cpp-0.6.0")
    );
}

#[test]
fn validation_rejects_malformed_pins_and_metadata() {
    let detector = ARTIFACTS.iter().find(|entry| entry.is_detector()).unwrap();
    let check = |entry| validate_catalog(&[entry, detector.clone()]);
    assert!(check(ARTIFACTS[0].clone()).is_ok());
    let mut bad_pin = ARTIFACTS[0].clone();
    bad_pin.sha256 = "not-a-sha256";
    assert!(check(bad_pin).is_err());

    for filename in [
        "model.gguf?download=1",
        "model.gguf#fragment",
        "../model.gguf",
        "CON.gguf",
        "LPT1.bin",
        "com1.gguf",
    ] {
        let mut invalid = ARTIFACTS[0].clone();
        invalid.filename = filename;
        assert!(check(invalid).is_err(), "accepted {filename}");
    }
    let mut invalid_repository = ARTIFACTS[0].clone();
    invalid_repository.repository = "example/../escape";
    assert!(check(invalid_repository).is_err());
    for (revision, sha256) in [
        (
            "A123456789012345678901234567890123456789",
            ARTIFACTS[0].sha256,
        ),
        (
            ARTIFACTS[0].revision,
            "A123456789012345678901234567890123456789012345678901234567890123",
        ),
    ] {
        let mut invalid = ARTIFACTS[0].clone();
        invalid.revision = revision;
        invalid.sha256 = sha256;
        assert!(check(invalid).is_err());
    }
    let mut oversized = ARTIFACTS[0].clone();
    oversized.bytes = 4_000_000_000;
    assert!(check(oversized).is_err());
    let mut invalid_id = ARTIFACTS[0].clone();
    invalid_id.id = "bad/id";
    assert!(check(invalid_id).is_err());

    let mut bad_metadata = ARTIFACTS[0].clone();
    bad_metadata.metadata.languages = &["en", "en"];
    assert!(check(bad_metadata).is_err());

    let mut bad_rank = ARTIFACTS[0].clone();
    bad_rank.metadata.ranking = Ranking {
        default: 10,
        regional: &[LanguageRank {
            language: "fr",
            rank: 0,
        }],
    };
    assert!(check(bad_rank).is_err());
}

#[test]
fn detector_role_is_reserved_and_local_identifiers_are_case_insensitive() {
    let detector = ARTIFACTS
        .iter()
        .find(|artifact| artifact.is_detector())
        .unwrap()
        .clone();
    for invalid in [
        {
            let mut artifact = detector.clone();
            artifact.id = "SPEECH-DETECTOR";
            artifact
        },
        {
            let mut artifact = detector.clone();
            artifact.variant = "silero-vad-v7";
            artifact
        },
        {
            let mut artifact = detector.clone();
            artifact.metadata.live = true;
            artifact
        },
        {
            let mut artifact = detector.clone();
            artifact.metadata.languages = &["en"];
            artifact
        },
        {
            let mut artifact = detector.clone();
            artifact.metadata.ranking = Ranking {
                default: 10,
                regional: &[LanguageRank {
                    language: "en",
                    rank: 0,
                }],
            };
            artifact
        },
    ] {
        let mut catalog = ARTIFACTS.to_vec();
        *catalog
            .iter_mut()
            .find(|entry| entry.is_detector())
            .unwrap() = invalid;
        assert!(validate_catalog(&catalog).is_err());
    }

    for id in ["CON", "com1", "speech-detector"] {
        let mut catalog = ARTIFACTS.to_vec();
        catalog[0].id = id;
        assert!(
            validate_catalog(&catalog).is_err(),
            "accepted reserved ID {id}"
        );
    }
    let mut catalog = ARTIFACTS.to_vec();
    catalog[1].id = "PARAKEET-V2";
    assert!(validate_catalog(&catalog).is_err());
}

#[test]
fn language_validation_is_shared_and_keeps_legacy_catalogue_tags_compatible() {
    for tag in ["en-419", "es-419", "zh-Hant", "en-US"] {
        assert!(valid_language(tag), "rejected valid tag {tag}");
    }
    for tag in ["en--US", "-en", "en-", "en-12", "en-ABCD123", "*"] {
        assert!(!valid_language(tag), "accepted invalid request tag {tag}");
    }
    assert!(valid_language("AUTO"));

    for artifact in ARTIFACTS {
        for language in artifact.metadata.languages {
            if *language != "*" {
                assert!(
                    valid_language_tag(language),
                    "catalogue has invalid language tag {language}"
                );
                assert!(
                    language.len() <= 16
                        && language
                            .bytes()
                            .all(|byte| byte.is_ascii_alphabetic() || byte == b'-'),
                    "published tag {language} is incompatible with desktop preference v3"
                );
            }
        }
    }
}

#[test]
fn identical_names_and_lengths_do_not_imply_identical_weights() {
    let fixture = |id, sha256| Artifact {
        id,
        repository: "test/test",
        revision: "fixture",
        filename: "ggml-model-q5_0.bin",
        bytes: 3,
        sha256,
        architecture: "whisper",
        variant: "whisper-medium",
        metadata: Metadata {
            engine_id: "transcribe-cpp-0.6.0",
            name: "Fixture",
            languages: &["en"],
            live: false,
            license: "MIT",
            hint: HintProfile::Whisper,
            auto: false,
            ranking: Ranking {
                default: 10,
                regional: &[],
            },
        },
    };
    let entries = [
        fixture("first", "invalid"),
        fixture(
            "second",
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        ),
    ];
    assert!(matches!(identify(&b"abc"[..], 3, &entries), Ok(a) if a.id == "second"));
    for input in ["ab", "abd", "abcd"] {
        assert!(matches!(
            identify(input.as_bytes(), 3, &entries),
            Err(VerificationError::Integrity)
        ));
    }
    assert!(matches!(
        identify(&b""[..], 0, &entries),
        Err(VerificationError::Unsupported)
    ));
}
