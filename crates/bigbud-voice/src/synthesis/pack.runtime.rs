use super::{
    ASSETS, matches, open_asset,
    platform::{owner, valid_file},
    private_directory, runtime_files,
};
use serde_json::Value;
use std::{
    fs::File,
    io::{self, Read, Seek},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};

#[cfg(target_os = "linux")]
const ONNX: &str = "libonnxruntime.so";
#[cfg(target_os = "linux")]
const SHERPA: &str = "libsherpa-onnx-c-api.so";
#[cfg(target_os = "macos")]
const ONNX: &str = "libonnxruntime.dylib";
#[cfg(target_os = "macos")]
const SHERPA: &str = "libsherpa-onnx-c-api.dylib";

use super::staging::Staging;
impl Staging {
    fn copy(&self, source: &Path, asset: &Value) -> Option<()> {
        let name = asset.get("name")?.as_str()?;
        if !matches!(name, ONNX | SHERPA) {
            return None;
        }
        let bytes = asset.get("bytes")?.as_u64()?;
        let mut input = open_asset(source, asset)?.take(bytes.checked_add(1)?);
        let path = self.0.join(name);
        let mut file = File::options()
            .create_new(true)
            .read(true)
            .write(true)
            .mode(0o500)
            .open(&path)
            .ok()?;
        if io::copy(&mut input, &mut file).ok()? != bytes {
            return None;
        }
        // Hash the exact staged bytes, not a second open of the installation.
        file.rewind().ok()?;
        let actual = file.metadata().ok()?;
        matches(file, asset)?;
        let current = path.symlink_metadata().ok()?;
        (valid_file(&current, bytes, owner())
            && current.dev() == actual.dev()
            && current.ino() == actual.ino())
        .then_some(())
    }
}
fn staged<T>(
    source: &Path,
    assets: &[Value],
    load: impl FnOnce(&Path, &Path) -> Option<T>,
) -> Option<T> {
    if !private_directory(source) || assets.len() != 2 {
        return None;
    }
    let mut staging = Staging::create(&[SHERPA, ONNX])?;
    for asset in assets {
        staging.copy(source, asset)?;
    }
    let result = load(&staging.0.join(ONNX), &staging.0.join(SHERPA));
    // RTLD_NOW maps both images synchronously; do not retain on-disk copies
    // for the lifetime of the engine, including on a failed second dlopen.
    staging.cleanup().ok()?;
    staging.0.clear();
    result
}

pub(in super::super) fn with_runtime<T>(
    root: &Path,
    load: impl FnOnce(&Path, &Path) -> Option<T>,
) -> Option<T> {
    if !root.is_absolute() || !private_directory(root) {
        return None;
    }
    let manifest = serde_json::from_str::<Value>(ASSETS).ok()?;
    staged(&root.join("runtime"), runtime_files(&manifest)?, load)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    fn fixture() -> (Staging, [Value; 2]) {
        let source = Staging::create(&[SHERPA, ONNX]).expect("private source");
        let assets = [SHERPA, ONNX].map(|name| {
            fs::write(source.0.join(name), b"abc").unwrap();
            serde_json::json!({"name":name,"bytes":3,"sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"})
        });
        (source, assets)
    }

    #[test]
    fn loads_only_private_verified_copies_and_cleans_up_on_success_or_failure() {
        for success in [true, false] {
            let (source, assets) = fixture();
            let mut observed = None;
            let result = staged(&source.0, &assets, |onnx, sherpa| {
                let directory = onnx.parent().unwrap();
                assert_ne!(directory, source.0);
                assert!(private_directory(directory));
                assert_eq!(sherpa.parent(), Some(directory));
                observed = Some(directory.to_owned());
                for copy in [onnx, sherpa] {
                    fs::write(source.0.join(copy.file_name().unwrap()), b"bad").unwrap();
                    assert_eq!(fs::read(copy).unwrap(), b"abc");
                }
                success.then_some(())
            });
            assert_eq!(result.is_some(), success);
            assert!(!observed.unwrap().exists());
        }
    }

    #[test]
    fn replacement_after_initial_verification_never_reaches_loader() {
        let (source, assets) = fixture();
        assert!(super::super::complete(&source.0, &assets));
        let path = source.0.join(ONNX);
        fs::remove_file(&path).unwrap();
        fs::write(&path, b"bad").unwrap();
        let reject = |_: &Path, _: &Path| -> Option<()> { panic!("must not load") };
        assert!(staged(&source.0, &assets, reject).is_none());
        fs::remove_file(&path).unwrap();
        symlink(source.0.join(SHERPA), &path).unwrap();
        assert!(staged(&source.0, &assets, reject).is_none());
    }
}
