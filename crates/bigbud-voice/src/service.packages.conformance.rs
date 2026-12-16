use super::{Catalog, check_memory};
use crate::packages::{FilePin, FileRole, PACKAGES, Package, Profile};
use serde_json::json;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

const FILES: &[FilePin] = &[
    FilePin {
        role: FileRole::Encoder,
        directory: "fixture-third",
        name: "encoder.onnx",
        bytes: 16,
        sha256: "702eef1be2df3a3a814dd0c4fbb73c6f8165eead366f27ddebec5bc4f11bc000",
    },
    FilePin {
        role: FileRole::Decoder,
        directory: "fixture-third",
        name: "decoder.onnx",
        bytes: 16,
        sha256: "7630b537dc1dfb0f381f6cd8547494058b7cbba34d05a1dc8c0f550ef5758010",
    },
    FilePin {
        role: FileRole::Joiner,
        directory: "fixture-third",
        name: "joiner.onnx",
        bytes: 15,
        sha256: "4b11480afce8c02ec836b5e0cc133c0e7e9385c5ff28308a6600f724b91f4c33",
    },
    FilePin {
        role: FileRole::Tokens,
        directory: "fixture-third",
        name: "tokens.txt",
        bytes: 15,
        sha256: "ad3c6fb3ad3eeef133a2b434ed2a5c7053baba7803ab08b5f2b291b9de65aaca",
    },
];

static THIRD_PACKAGE: Package = Package {
    id: "fixture-third",
    profile: Profile::Windowed,
    revision: "7777777777777777777777777777777777777777",
    repository: "example/fixture",
    directory: "fixture-third",
    name: "Inert third package fixture",
    license: "test-only",
    languages: &["auto", "en", "yo"],
    regional_languages: &["yo"],
    files: FILES,
};
static REGISTRY: &[Package] = &[THIRD_PACKAGE];
static NEXT_DIRECTORY: AtomicU64 = AtomicU64::new(0);

struct TestDirectory(PathBuf);

impl TestDirectory {
    fn new() -> Self {
        let sequence = NEXT_DIRECTORY.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "bigbud-voice-conformance-{}-{sequence}",
            std::process::id()
        ));
        fs::create_dir(&path).expect("create unique conformance directory");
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

#[test]
fn inert_third_package_conforms_without_production_dispatch_or_inference() {
    assert!(crate::packages::validate(REGISTRY));
    assert_eq!(PACKAGES.len(), 2);
    assert!(crate::packages::find(THIRD_PACKAGE.id).is_none());

    let digest = THIRD_PACKAGE.digest();
    let hello = json!({"packageDigests":[digest]});
    let negotiated = Catalog::negotiate_registry(&hello, REGISTRY).expect("exact pin");
    let ready = negotiated.ready();
    assert_eq!(ready["packageDigests"], json!([THIRD_PACKAGE.digest()]));
    let mut expected_capabilities = vec![
        "scan",
        "verify",
        "dictation",
        "cleanup",
        "hold-lease",
        "packages-v1",
    ];
    if super::runtime_available() {
        expected_capabilities.push("sherpa-onnx-2.0.4");
    }
    assert_eq!(ready["capabilities"], json!(expected_capabilities));
    assert!(Catalog::negotiate_registry(&json!({"packageDigests":["absent"]}), REGISTRY).is_err());
    assert!(
        Catalog::negotiate_registry(&json!({"packageDigests":[digest, "extra"]}), REGISTRY)
            .is_err()
    );
    assert!(THIRD_PACKAGE.supports("YO-ng"));
    assert!(THIRD_PACKAGE.regional("yo-NG"));
    assert!(!THIRD_PACKAGE.supports("fr"));
    assert!(check_memory(&json!({"freeRam":(2560_u64 << 20) - 1}), &THIRD_PACKAGE).is_err());
    assert!(check_memory(&json!({"freeRam":2560_u64 << 20}), &THIRD_PACKAGE).is_ok());

    let root = TestDirectory::new();
    for (file, data) in THIRD_PACKAGE.files.iter().zip([
        b"encoder fixture\n".as_slice(),
        b"decoder fixture\n".as_slice(),
        b"joiner fixture\n".as_slice(),
        b"tokens fixture\n".as_slice(),
    ]) {
        assert_eq!(data.len() as u64, file.bytes);
        let partial = root.path().join(format!(
            "{}.{}.{}.partial",
            THIRD_PACKAGE.id,
            THIRD_PACKAGE.digest(),
            file.role.as_str()
        ));
        fs::write(partial, data).expect("stage role-pinned fixture");
    }
    let probed = std::cell::Cell::new(false);
    THIRD_PACKAGE
        .install(root.path(), |staged| {
            THIRD_PACKAGE.verify(staged)?;
            probed.set(true);
            Ok(())
        })
        .expect("probe and install package");
    assert!(probed.get());

    let mut restarted = Catalog::negotiate_registry(&hello, REGISTRY).expect("restart negotiation");
    let mut models = Vec::new();
    let mut ranked = Vec::new();
    restarted.scan(
        root.path(),
        &[],
        &json!({}),
        "yo-NG",
        &mut models,
        &mut ranked,
    );
    assert_eq!(models.len(), 1);
    assert_eq!(models[0]["id"], THIRD_PACKAGE.id);
    assert_eq!(models[0]["installed"], true);
    assert_eq!(models[0]["regional"], true);
    assert_eq!(ranked, [THIRD_PACKAGE.id]);
    let (discovered, external) = THIRD_PACKAGE
        .discover(root.path(), &[])
        .expect("discover installed package after restart");
    assert!(!external);
    THIRD_PACKAGE
        .verify(&discovered)
        .expect("verify discovered bytes");

    let mut phrases = crate::transducer::Phrases::default();
    let mut decodes = 0;
    let preview = phrases
        .feed(
            &vec![0.2; 4 * crate::recognition::SAMPLE_RATE],
            true,
            |_| {
                decodes += 1;
                Ok::<_, ()>(crate::transducer::normalize("<|yo|> Ẹ káàárọ̀"))
            },
        )
        .expect("window preview");
    assert_eq!(preview, Some((String::new(), "Ẹ káàárọ̀".to_owned())));
    let pause = vec![0.0; 35 * (crate::recognition::SAMPLE_RATE / 50)];
    phrases
        .feed(&pause, true, |_| {
            decodes += 1;
            Ok::<_, ()>(crate::transducer::normalize("<|yo|> Ẹ káàárọ̀"))
        })
        .expect("commit window at pause");
    phrases
        .feed(&[0.2; 128], false, |_| {
            decodes += 1;
            Ok::<_, ()>(crate::transducer::normalize("|yo|> بк"))
        })
        .expect("append final window");
    let final_text = phrases
        .finish(|_| {
            decodes += 1;
            Ok::<_, ()>(crate::transducer::normalize("|yo|> بк"))
        })
        .expect("finalize windowed phrases");
    assert_eq!(final_text, "Ẹ káàárọ̀ 68");
    assert_eq!(decodes, 3, "preview must not be duplicated as a final");

    THIRD_PACKAGE.remove(root.path()).expect("remove package");
    assert!(THIRD_PACKAGE.discover(root.path(), &[]).is_none());
    assert_eq!(PACKAGES.len(), 2);
    assert!(crate::packages::find(THIRD_PACKAGE.id).is_none());
}
