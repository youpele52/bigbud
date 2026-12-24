use serde_json::Value;
use std::fs::{self, File, Metadata};
use std::path::Path;
#[cfg(unix)]
#[path = "pack.unix.rs"]
mod platform;
#[cfg(windows)]
#[path = "pack.windows.rs"]
mod platform;
use platform::{open_asset, private_directory};
#[cfg(unix)]
#[path = "pack.runtime.rs"]
mod runtime;
#[cfg(windows)]
use platform as runtime;
#[path = "pack.model.rs"]
mod model;
#[path = "pack.staging.rs"]
mod staging;
pub(super) use model::with_model;
const ASSETS: &str = include_str!("../../../../apps/desktop/src/voice/pack.assets.json");

pub(super) fn with_runtime<T>(
    root: &Path,
    load: impl FnOnce(&Path, &Path) -> Option<T>,
) -> Option<T> {
    if !root.is_absolute() || !private_directory(root) {
        return None;
    }
    #[cfg(windows)]
    let _stage = staging::stage_root()?;
    let source = root.join("runtime");
    if !private_directory(&source) || fs::read_dir(&source).ok()?.count() != 2 {
        return None;
    }
    // Each loader verifies the exact staged or locked bytes before mapping either image.
    runtime::with_runtime(root, load)
}

fn runtime_files(manifest: &Value) -> Option<&[Value]> {
    target_files(manifest, std::env::consts::OS, std::env::consts::ARCH)
}

fn target_files<'a>(manifest: &'a Value, os: &str, arch: &str) -> Option<&'a [Value]> {
    let key = match (os, arch) {
        ("macos", "aarch64") => return Some(manifest.get("runtime")?.as_array()?),
        ("macos", "x86_64") => "darwin-x64",
        ("linux", "x86_64") => "linux-x64",
        ("windows", "x86_64") => "win32-x64",
        _ => return None,
    };
    Some(
        manifest
            .get("runtimes")?
            .get(key)?
            .get("files")?
            .as_array()?,
    )
}
fn matches(reader: File, asset: &Value) -> Option<()> {
    let hash = crate::catalog::digest(reader, asset.get("bytes")?.as_u64()?).ok()?;
    (asset.get("sha256")?.as_str()? == hash).then_some(())
}

fn complete(path: &Path, files: &[Value]) -> bool {
    private_directory(path)
        && !files.is_empty()
        && fs::read_dir(path).is_ok_and(|entries| entries.count() == files.len())
        && files.iter().all(|asset| {
            open_asset(path, asset)
                .and_then(|reader| matches(reader, asset))
                .is_some()
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selects_only_the_pinned_runtime_for_each_desktop_target() {
        let manifest: Value = serde_json::from_str(ASSETS).unwrap();
        let mac = ["libonnxruntime.dylib", "libsherpa-onnx-c-api.dylib"];
        for (os, arch, names) in [
            ("macos", "aarch64", mac),
            ("macos", "x86_64", mac),
            (
                "windows",
                "x86_64",
                ["onnxruntime.dll", "sherpa-onnx-c-api.dll"],
            ),
            (
                "linux",
                "x86_64",
                ["libonnxruntime.so", "libsherpa-onnx-c-api.so"],
            ),
        ] {
            let assets = target_files(&manifest, os, arch).unwrap();
            assert_eq!(assets.len(), 2);
            for name in names {
                assert!(
                    assets
                        .iter()
                        .any(|a| a.get("name").and_then(Value::as_str) == Some(name))
                );
            }
        }
        assert_ne!(
            target_files(&manifest, "macos", "aarch64"),
            target_files(&manifest, "macos", "x86_64")
        );
        assert!(target_files(&manifest, "linux", "aarch64").is_none());
        assert!(target_files(&manifest, "windows", "x86").is_none());
    }

    #[test]
    fn refuses_unknown_incomplete_or_modified_packs() {
        let root = std::env::temp_dir().join(format!("tts-integrity-{}", std::process::id()));
        let mut builder = fs::DirBuilder::new();
        builder.recursive(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&root).expect("new directory");
        assert!(with_model(&root, "..", |_| Some(())).is_none());
        assert!(with_model(&root, "kokoro", |_| Some(())).is_none());
        let file = root.join("test");
        fs::write(&file, b"abc").expect("fixture");
        let files = [
            serde_json::json!({"name":"test","bytes":3,"sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"}),
        ];
        assert!(complete(&root, &files));
        #[cfg(unix)]
        assert!(!platform::valid_file(
            &file.metadata().unwrap(),
            3,
            platform::owner().wrapping_add(1)
        ));
        let alias = root.with_extension("alias");
        fs::hard_link(&file, &alias).unwrap();
        assert!(!complete(&root, &files));
        fs::remove_file(alias).unwrap();
        fs::write(&file, b"abd").expect("modified fixture");
        assert!(!complete(&root, &files));
        fs::remove_file(file).expect("clean fixture");
        fs::remove_dir(root).expect("clean directory");
    }
}
