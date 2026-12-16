use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::catalog::{FilePin, FileRole, Package, Profile, find};

const EMPTY_SHA256: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const TEST_FILES: &[FilePin] = &[
    pin(FileRole::Encoder, "encoder.onnx"),
    pin(FileRole::Decoder, "decoder.onnx"),
    pin(FileRole::Joiner, "joiner.onnx"),
    pin(FileRole::Tokens, "tokens.txt"),
];

const fn pin(role: FileRole, name: &'static str) -> FilePin {
    FilePin {
        role,
        directory: "synthetic",
        name,
        bytes: 0,
        sha256: EMPTY_SHA256,
    }
}

static TEST_PACKAGE: Package = Package {
    id: "synthetic-package",
    profile: Profile::Online,
    revision: "0123456789012345678901234567890123456789",
    repository: "owner/repository",
    directory: "synthetic",
    name: "Synthetic",
    license: "test-only",
    languages: &["auto", "en", "en-NG", "pcm", "ha", "ig", "yo"],
    regional_languages: &["en-NG", "pcm", "ha", "ig", "yo"],
    files: TEST_FILES,
};

static NEXT_DIRECTORY: AtomicU64 = AtomicU64::new(0);

struct TestDirectory(PathBuf);

impl TestDirectory {
    fn new() -> Self {
        let sequence = NEXT_DIRECTORY.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "bigbud-voice-package-test-{}-{sequence}",
            std::process::id()
        ));
        fs::create_dir(&path).expect("create unique test directory");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TestDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn stage_partials(root: &Path) {
    for file in TEST_PACKAGE.files {
        fs::write(
            super::filesystem::partial_path(root, &TEST_PACKAGE, file),
            [],
        )
        .expect("write fixture partial");
    }
}

#[test]
fn package_metadata_digest_and_language_rules_are_stable() {
    let mini = find("tok234-mini-int8").expect("mini catalogue entry");
    let metadata = mini.metadata(false, false);
    assert_eq!(metadata["previewMode"], "streaming");
    assert_eq!(metadata["files"][0]["filename"], "encoder.onnx");
    assert_eq!(mini.digest().len(), 64);
    assert!(mini.supports("AUTO"));
    assert!(mini.supports("en"));
    assert!(mini.supports("en-US"));
    assert!(mini.supports("EN_ng"));
    assert!(mini.supports("PCM-NG"));
    assert!(!mini.supports("auto-NG"));
    assert!(!mini.supports("en--US"));
    assert!(!mini.supports("fr"));
    assert!(mini.regional("pcm"));
    assert!(mini.regional("ha-NG"));
    assert!(mini.regional("en-NG"));
    assert!(!mini.regional("en-US"));
    assert!(!mini.regional("en"));
}

#[test]
fn install_probes_before_atomic_promotion_and_verifies_content() {
    let root = TestDirectory::new();
    stage_partials(root.path());
    let probed = std::cell::Cell::new(false);
    TEST_PACKAGE
        .install(root.path(), |staged| {
            TEST_PACKAGE.verify(staged)?;
            probed.set(true);
            Ok(())
        })
        .expect("install synthetic package");
    assert!(probed.get());
    let active = super::filesystem::package_path(root.path(), &TEST_PACKAGE);
    TEST_PACKAGE
        .verify(&active)
        .expect("verify promoted package");
    assert_eq!(
        TEST_PACKAGE.discover(root.path(), &[]),
        Some((
            fs::canonicalize(active).expect("canonical active package"),
            false
        ))
    );
}

#[test]
fn failed_probe_rolls_back_without_publishing_or_deleting_partials() {
    let root = TestDirectory::new();
    stage_partials(root.path());
    let error = TEST_PACKAGE.install(root.path(), |_| {
        Err(std::io::Error::other("probe rejected"))
    });
    assert!(error.is_err());
    assert!(!super::filesystem::package_path(root.path(), &TEST_PACKAGE).exists());
    for file in TEST_PACKAGE.files {
        assert!(super::filesystem::partial_path(root.path(), &TEST_PACKAGE, file).exists());
    }
    assert!(
        !root
            .path()
            .join(format!(
                ".{}.{}.installing",
                TEST_PACKAGE.id,
                TEST_PACKAGE.digest()
            ))
            .exists()
    );
}

#[test]
fn corrupted_partial_is_discarded_and_explicit_remove_clears_damaged_package() {
    let root = TestDirectory::new();
    stage_partials(root.path());
    let bad_partial =
        super::filesystem::partial_path(root.path(), &TEST_PACKAGE, &TEST_PACKAGE.files[0]);
    fs::write(&bad_partial, b"bad").expect("corrupt partial");
    assert!(TEST_PACKAGE.install(root.path(), |_| Ok(())).is_err());
    assert!(!super::filesystem::package_path(root.path(), &TEST_PACKAGE).exists());

    stage_partials(root.path());
    TEST_PACKAGE
        .install(root.path(), |_| Ok(()))
        .expect("install package");
    let active = super::filesystem::package_path(root.path(), &TEST_PACKAGE);
    fs::write(active.join("tokens.txt"), b"corrupt").expect("corrupt installed component");
    assert!(TEST_PACKAGE.verify(&active).is_err());
    TEST_PACKAGE
        .remove(root.path())
        .expect("remove damaged package safely");
    assert!(!active.exists());
}

#[cfg(windows)]
#[test]
fn windows_file_identity_distinguishes_same_length_files_and_rejects_hardlinks() {
    let root = TestDirectory::new();
    let first_path = root.path().join("first.bin");
    let second_path = root.path().join("second.bin");
    fs::write(&first_path, b"same").expect("write first fixture");
    fs::write(&second_path, b"size").expect("write second fixture");
    let first = super::filesystem::checked_file(&first_path, 4).expect("open first fixture");
    let second = super::filesystem::checked_file(&second_path, 4).expect("open second fixture");
    assert_ne!(
        super::filesystem::windows_identity(&first).expect("identify first fixture"),
        super::filesystem::windows_identity(&second).expect("identify second fixture")
    );

    let linked_path = root.path().join("linked.bin");
    fs::hard_link(&first_path, &linked_path).expect("create hardlink fixture");
    assert!(super::filesystem::checked_file(&linked_path, 4).is_err());
}

#[cfg(windows)]
#[test]
fn windows_path_replacement_changes_identity_even_when_length_is_unchanged() {
    let root = TestDirectory::new();
    let target = root.path().join("component.bin");
    let replacement = root.path().join("replacement.bin");
    let displaced = root.path().join("displaced.bin");
    fs::write(&target, b"first").expect("write original fixture");
    fs::write(&replacement, b"other").expect("write replacement fixture");

    let opened_before_replacement =
        super::filesystem::checked_file(&target, 5).expect("open original fixture");
    fs::rename(&target, &displaced).expect("displace original path");
    fs::rename(&replacement, &target).expect("replace component path");
    let opened_after_replacement =
        super::filesystem::checked_file(&target, 5).expect("open replacement fixture");
    assert_ne!(
        super::filesystem::windows_identity(&opened_before_replacement)
            .expect("identify original handle"),
        super::filesystem::windows_identity(&opened_after_replacement)
            .expect("identify replacement handle")
    );
}

#[cfg(unix)]
#[test]
fn verification_rejects_external_hardlinks_and_ordinary_symlinks() {
    use std::os::unix::fs::symlink;
    let root = TestDirectory::new();
    stage_partials(root.path());
    let source =
        super::filesystem::partial_path(root.path(), &TEST_PACKAGE, &TEST_PACKAGE.files[0]);
    let hardlinked =
        super::filesystem::partial_path(root.path(), &TEST_PACKAGE, &TEST_PACKAGE.files[1]);
    fs::remove_file(&hardlinked).expect("remove token partial");
    fs::hard_link(&source, &hardlinked).expect("create hardlink fixture");
    assert!(TEST_PACKAGE.install(root.path(), |_| Ok(())).is_err());

    fs::remove_file(&hardlinked).expect("remove hardlink fixture");
    stage_partials(root.path());
    let active = super::filesystem::package_path(root.path(), &TEST_PACKAGE);
    fs::create_dir(&active).expect("create malicious package directory");
    for file in TEST_PACKAGE.files {
        let path = active.join(file.filename());
        if file.role == FileRole::Encoder {
            let outside = root.path().join("external-model-file");
            fs::write(&outside, []).expect("write external linked file");
            symlink(outside, path).expect("create symlink fixture");
        } else {
            fs::write(path, []).expect("write component fixture");
        }
    }
    assert!(TEST_PACKAGE.verify(&active).is_err());
    let external = root.path().join("external-model-file");
    TEST_PACKAGE
        .remove(root.path())
        .expect("unlink managed package links");
    assert!(external.exists());
}

#[test]
fn stale_staging_is_recovered_damaged_installs_are_repaired_and_remove_clears_partials() {
    let root = TestDirectory::new();
    let stale = root.path().join(format!(
        ".{}.{}.installing",
        TEST_PACKAGE.id,
        TEST_PACKAGE.digest()
    ));
    fs::create_dir(&stale).expect("create stale staging directory");
    fs::write(stale.join("encoder.onnx"), []).expect("write stale staged component");
    stage_partials(root.path());
    TEST_PACKAGE
        .install(root.path(), |_| Ok(()))
        .expect("recover stale install");

    let active = super::filesystem::package_path(root.path(), &TEST_PACKAGE);
    fs::remove_file(active.join("decoder.onnx")).expect("damage installed package");
    stage_partials(root.path());
    TEST_PACKAGE
        .install(root.path(), |_| Ok(()))
        .expect("repair damaged package");
    TEST_PACKAGE
        .verify(&active)
        .expect("verify repaired package");
    assert!(
        TEST_PACKAGE
            .files
            .iter()
            .all(
                |file| !super::filesystem::partial_path(root.path(), &TEST_PACKAGE, file).exists()
            )
    );

    stage_partials(root.path());
    TEST_PACKAGE
        .remove(root.path())
        .expect("remove managed package");
    assert!(!active.exists());
    assert!(
        TEST_PACKAGE
            .files
            .iter()
            .all(
                |file| !super::filesystem::partial_path(root.path(), &TEST_PACKAGE, file).exists()
            )
    );
}

#[cfg(unix)]
#[test]
fn approved_hugging_face_snapshot_links_verify_and_discover_safely() {
    use std::os::unix::fs::symlink;
    let root = TestDirectory::new();
    let repository = root.path().join("models--owner--repository");
    let snapshot = repository
        .join("snapshots")
        .join(TEST_PACKAGE.revision)
        .join("synthetic");
    let blobs = repository.join("blobs");
    fs::create_dir_all(&snapshot).expect("create snapshot directory");
    fs::create_dir(&blobs).expect("create blob directory");
    for (index, file) in TEST_PACKAGE.files.iter().enumerate() {
        let blob = blobs.join(format!("blob-{index}"));
        fs::write(&blob, []).expect("write snapshot blob");
        symlink(blob, snapshot.join(file.filename())).expect("link snapshot component");
    }
    let approved = vec![root.path().to_string_lossy().into_owned()];
    let (found, external) = TEST_PACKAGE
        .discover(&root.path().join("managed"), &approved)
        .expect("discover snapshot");
    assert!(external);
    TEST_PACKAGE
        .verify(&found)
        .expect("verify discovered snapshot before loading");
}

#[test]
fn external_discovery_requires_complete_verified_package() {
    let root = TestDirectory::new();
    let candidate = root.path().join("approved-model");
    fs::create_dir(&candidate).expect("create external candidate");
    for file in TEST_PACKAGE.files {
        fs::write(candidate.join(file.filename()), []).expect("write external component");
    }
    let approved = vec![root.path().to_string_lossy().into_owned()];
    assert_eq!(
        TEST_PACKAGE.discover(&root.path().join("managed"), &approved),
        Some((
            fs::canonicalize(&candidate).expect("canonical external package"),
            true
        ))
    );
    fs::write(candidate.join("extra.bin"), b"untrusted").expect("add undeclared component");
    assert_eq!(
        TEST_PACKAGE.discover(&root.path().join("managed"), &approved),
        None
    );
}
