use super::{speak, voices};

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
