use super::{VoiceCandidate, select_voice_index, speak, voices};

fn candidate(id: &str, language: &str, system_index: usize) -> VoiceCandidate {
    VoiceCandidate {
        id: id.to_owned(),
        language: language.to_owned(),
        system_index,
    }
}

#[test]
fn prefers_apple_language_voice_over_enumeration_order() {
    let candidates = [
        candidate("com.apple.voice.en-US.first", "en-US", 0),
        candidate("com.apple.voice.en-US.preferred", "en-US", 1),
    ];

    let selected = select_voice_index(
        &candidates,
        Some("com.apple.voice.en-US.preferred"),
        "en-US",
    );

    assert_eq!(selected, Some(1));
}

#[test]
fn ignores_preferred_voice_unless_it_is_an_eligible_installed_candidate() {
    let candidates = [
        candidate("com.apple.voice.en-US", "en-US", 0),
        candidate("com.apple.voice.en-GB", "en-GB", 1),
    ];

    let selected = select_voice_index(&candidates, Some("com.apple.voice.personal.en-US"), "en-US");

    assert_eq!(selected, Some(0));
}

#[test]
fn uses_exact_language_before_base_language_fallback() {
    let candidates = [
        candidate("com.apple.voice.en-GB", "en-GB", 0),
        candidate("com.apple.voice.en-US", "en-US", 1),
    ];

    let selected = select_voice_index(&candidates, None, "en-US");

    assert_eq!(selected, Some(1));
}

#[test]
fn falls_back_to_a_matching_base_language() {
    let candidates = [
        candidate("com.apple.voice.en-GB", "en-GB", 0),
        candidate("com.apple.voice.fr-FR", "fr-FR", 1),
    ];

    let selected = select_voice_index(&candidates, None, "en-AU");

    assert_eq!(selected, Some(0));
}

#[test]
fn enumerates_apple_system_voices() {
    let installed = voices();
    assert!(
        !installed.is_empty(),
        "expected installed Apple system voices"
    );
    assert!(installed.iter().all(|voice| {
        voice["id"]
            .as_str()
            .is_some_and(|id| id.starts_with("com.apple.voice."))
            && voice["name"].as_str().is_some()
            && voice["language"].as_str().is_some()
    }));
}

#[test]
#[ignore = "plays audible speech; run explicitly on a Mac with a local voice"]
fn speaks_a_brief_local_synthetic_sample() {
    let voice = voices().into_iter().next().expect("installed Apple voice");
    speak(
        voice["id"].as_str(),
        voice["language"].as_str().expect("voice language"),
        "This is a local system voice test.",
        1.0,
    )
    .expect("native speech should complete");
}
