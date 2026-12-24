use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

static NEXT_ROOT: AtomicUsize = AtomicUsize::new(0);

struct TestRoot(PathBuf);

impl TestRoot {
    fn new() -> Self {
        loop {
            let id = NEXT_ROOT.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "bigbud-voice-discovery-{}-{id}",
                std::process::id()
            ));
            match fs::create_dir(&path) {
                Ok(()) => return Self(path),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => panic!("failed to create test root: {error}"),
            }
        }
    }
}

impl Drop for TestRoot {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).expect("failed to remove owned test root");
    }
}

#[test]
fn metadata_has_hex_language_and_license_labels() {
    let (name, languages, _, license) = model_description("parakeet-v3");
    assert_eq!(name, "Parakeet v3");
    assert!(languages.contains(&"fr") && languages.contains(&"en"));
    assert_eq!(license, "CC-BY-4.0");
    assert_eq!(model_description("orukeet").3, "CC-BY-SA-4.0");
    assert_eq!(model_description("parakeet-ultra").3, "CC-BY-4.0");
}

#[test]
fn tok234_detects_the_language_without_a_forced_runtime_hint() {
    for id in ["tok234-mini", "tok234"] {
        let (_, languages, live, _) = model_description(id);
        assert_eq!(live, id == "tok234-mini");
        for language in ["en-NG", "pcm", "ha", "ig", "yo"] {
            assert!(languages.contains(&language));
            assert_eq!(language_hint(id, language), None);
        }
    }
}

#[test]
fn same_size_candidates_remain_distinguishable_and_duplicate_paths_are_skipped() {
    let (first, second) = ARTIFACTS
        .iter()
        .enumerate()
        .find_map(|(index, artifact)| {
            ARTIFACTS[index + 1..]
                .iter()
                .find(|other| other.bytes == artifact.bytes)
                .map(|other| (artifact, other))
        })
        .expect("catalog should contain distinct artifacts with the same size");
    let root = TestRoot::new();
    let first_path = root.0.join("first.gguf");
    let second_path = root.0.join("second.gguf");
    let mut found = HashMap::new();
    found.insert(
        first.id,
        FoundArtifact {
            artifact: first,
            path: first_path.clone(),
            external: true,
        },
    );

    assert!(candidate_is_resolved(&first_path, first.bytes, &found));
    assert!(!candidate_is_resolved(&second_path, second.bytes, &found));
    for artifact in ARTIFACTS
        .iter()
        .filter(|artifact| artifact.bytes == first.bytes)
    {
        found.entry(artifact.id).or_insert_with(|| FoundArtifact {
            artifact,
            path: second_path.clone(),
            external: true,
        });
    }
    assert!(candidate_is_resolved(&second_path, second.bytes, &found));
}

#[test]
fn hidden_and_partial_candidate_names_are_not_eligible() {
    assert!(is_hidden_or_partial(Path::new(".hidden.gguf")));
    assert!(is_hidden_or_partial(Path::new("weights.gguf.partial")));
    assert!(!is_hidden_or_partial(Path::new("weights.gguf")));
}

#[test]
fn rejects_hex_manifest_paths_outside_the_authorized_root() {
    let root = TestRoot::new();
    let elsewhere = TestRoot::new();
    fs::write(elsewhere.0.join("weights.gguf"), b"outside root").unwrap();
    let artifact = ARTIFACTS
        .iter()
        .find(|item| item.id == "speech-detector")
        .unwrap();
    let manifest = root.0.join("0123456789abcdef.json");
    fs::write(
        &manifest,
        json!({
            "path": elsewhere.0.join("weights.gguf"),
            "bytes": artifact.bytes,
            "sha256": artifact.sha256,
        })
        .to_string(),
    )
    .unwrap();
    let mut found = HashMap::new();
    inspect_manifest(
        &manifest,
        &root.0,
        Some(root.0.as_path()),
        &mut found,
        &mut VerificationCache::default(),
    );
    assert!(found.is_empty());
}

#[cfg(unix)]
#[test]
fn manifest_fifo_is_rejected_without_opening_it() {
    use std::process::Command;
    use std::sync::mpsc;
    use std::time::Duration;

    let root = TestRoot::new();
    let fifo = root.0.join("weights.gguf");
    let status = Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .expect("mkfifo should be available on Unix");
    assert!(status.success());

    let artifact = ARTIFACTS
        .iter()
        .find(|item| item.id == "speech-detector")
        .unwrap();
    let manifest = root.0.join("0123456789abcdef.json");
    fs::write(
        &manifest,
        json!({
            "path": fifo,
            "bytes": artifact.bytes,
            "sha256": artifact.sha256,
        })
        .to_string(),
    )
    .unwrap();

    let (sender, receiver) = mpsc::channel();
    let root_path = root.0.clone();
    std::thread::spawn(move || {
        let mut found = HashMap::new();
        inspect_manifest(
            &root_path.join("0123456789abcdef.json"),
            &root_path,
            Some(root_path.as_path()),
            &mut found,
            &mut VerificationCache::default(),
        );
        sender.send(found.is_empty()).unwrap();
    });
    assert!(
        receiver
            .recv_timeout(Duration::from_secs(3))
            .expect("discovery must reject a FIFO without blocking")
    );
}

#[test]
fn missing_external_root_does_not_abort_discovery() {
    let managed = TestRoot::new();
    let valid = TestRoot::new();
    let missing = valid.0.join("missing");

    let found = scan(
        &managed.0,
        &[
            "relative-root-is-malformed".to_owned(),
            missing.to_string_lossy().into_owned(),
            valid.0.to_string_lossy().into_owned(),
        ],
        &mut VerificationCache::default(),
    )
    .expect("a missing external root should be skipped");

    assert!(found.is_empty());
}

#[cfg(unix)]
#[test]
fn hf_snapshot_links_reuse_only_targets_inside_the_repository_cache() {
    use std::os::unix::fs::symlink;

    let cache = TestRoot::new();
    let elsewhere = TestRoot::new();
    let repository = cache.0.join("models--example--speech");
    let blobs = repository.join("blobs");
    let snapshots = repository.join("snapshots/revision");
    fs::create_dir_all(&blobs).unwrap();
    fs::create_dir_all(&snapshots).unwrap();
    let blob = blobs.join("verified-digest");
    let outside = elsewhere.0.join("external-file");
    fs::write(&blob, b"cache model").unwrap();
    fs::write(&outside, b"external model").unwrap();
    let cached_link = snapshots.join("model.gguf");
    let escaping_link = snapshots.join("outside.gguf");
    symlink(&blob, &cached_link).unwrap();
    symlink(&outside, &escaping_link).unwrap();

    assert_eq!(
        approved_snapshot_target(&cached_link, &cache.0),
        Some(fs::canonicalize(&blob).unwrap())
    );
    assert_eq!(approved_snapshot_target(&escaping_link, &cache.0), None);
}

#[cfg(unix)]
#[test]
fn managed_root_symlink_alias_does_not_mark_files_external() {
    use std::os::unix::fs::symlink;

    let managed = TestRoot::new();
    let container = TestRoot::new();
    let alias = container.0.join("managed-alias");
    symlink(&managed.0, &alias).expect("failed to create managed-root alias");
    let canonical_managed = fs::canonicalize(&alias).expect("failed to resolve alias");
    let artifact = ARTIFACTS
        .iter()
        .find(|item| item.id == "speech-detector")
        .unwrap();
    let managed_target = model_path(&managed.0, artifact);
    fs::write(&managed_target, b"test model").unwrap();
    let unrelated_file = managed.0.join("unrelated.gguf");
    fs::write(&unrelated_file, b"unrelated").unwrap();

    assert!(!is_external(
        &managed_target,
        artifact,
        Some(&canonical_managed)
    ));
    assert!(is_external(
        &unrelated_file,
        artifact,
        Some(&canonical_managed)
    ));
}

#[test]
fn resolves_runtime_language_hints_like_hex() {
    assert_eq!(language_hint("whisper", "fil"), Some("tl".into()));
    assert_eq!(language_hint("whisper", "nb"), Some("no".into()));
    assert_eq!(
        language_hint("nemotron-3-5-asr", "pt"),
        Some("pt-BR".into())
    );
    assert_eq!(language_hint("qwen", "zh"), None);
    assert_eq!(language_hint("parakeet-v3", "fr"), None);
}
