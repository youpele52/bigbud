use super::{ASSETS, complete, matches, platform, private_directory, staging::Staging};
use serde_json::Value;
use std::{
    env,
    fs::File,
    io::{self, Read, Seek},
    path::Path,
};
const VARIANT_FILES: &[&str] = &["model.onnx", "voices.bin", "tokens.txt", "lexicon.txt"];
const POCKET_FILES: &[&str] = &[
    "lm_main.int8.onnx",
    "lm_flow.int8.onnx",
    "encoder.onnx",
    "decoder.int8.onnx",
    "text_conditioner.onnx",
    "vocab.json",
    "token_scores.json",
    "voice-0.wav",
    "voice-1.wav",
];
const FILES: &[&str] = &["model.int8.onnx", "voices.bin", "tokens.txt", "lexicon.txt"];

// The variable names must match the ones worker.ts derives from pack IDs.
fn source(model: &str) -> Option<(&'static str, &'static [&'static str])> {
    Some(match model {
        "kokoro" => ("BIGBUD_TTS_EXTERNAL_KOKORO", FILES),
        "kitten" => ("BIGBUD_TTS_EXTERNAL_KITTEN", FILES),
        "kitten-micro" => ("BIGBUD_TTS_EXTERNAL_KITTEN_MICRO", VARIANT_FILES),
        "kitten-mini" => ("BIGBUD_TTS_EXTERNAL_KITTEN_MINI", VARIANT_FILES),
        "pocket" => ("BIGBUD_TTS_EXTERNAL_POCKET", POCKET_FILES),
        "kokoro-full" => ("BIGBUD_TTS_EXTERNAL_KOKORO_FULL", VARIANT_FILES),
        _ => return None,
    })
}

pub(in super::super) fn with_model<T>(
    root: &Path,
    model: &str,
    load: impl FnOnce(&Path) -> Option<T>,
) -> Option<T> {
    let (key, files) = source(model)?;
    if !root.is_absolute() || !private_directory(root) {
        return None;
    }
    let manifest = serde_json::from_str::<Value>(ASSETS).ok()?;
    let assets = manifest.get(model)?.as_array()?;
    match env::var_os(key) {
        None => {
            let dir = root.join(model);
            if !complete(&dir, assets) {
                return None;
            }
            load(&dir)
        }
        Some(path) => external(Path::new(&path), assets, files, load),
    }
}

fn external<T>(
    source: &Path,
    assets: &[Value],
    files: &'static [&'static str],
    load: impl FnOnce(&Path) -> Option<T>,
) -> Option<T> {
    if !source.is_absolute()
        || assets.len() != files.len()
        || !source.symlink_metadata().ok()?.is_dir()
    {
        return None;
    }
    #[cfg(windows)]
    let _source = platform::pin_directories(source)?;
    let mut staging = Staging::create(files)?;
    #[cfg(windows)]
    let mut pins = platform::pin_directories(&staging.0)?;
    for name in files {
        let asset = assets
            .iter()
            .find(|a| a.get("name").and_then(Value::as_str) == Some(*name))?;
        let bytes = asset.get("bytes")?.as_u64()?;
        let mut input = platform::open_external(source, asset)?.take(bytes.checked_add(1)?);
        let mut options = File::options();
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o400);
        }
        let mut output = options
            .create_new(true)
            .read(true)
            .write(true)
            .open(staging.0.join(name))
            .ok()?;
        if io::copy(&mut input, &mut output).ok()? != bytes {
            return None;
        }
        output.rewind().ok()?;
        #[cfg(unix)]
        matches(output, asset)?;
        #[cfg(windows)]
        {
            drop(output);
            let file = platform::open_asset(&staging.0, asset)?;
            matches(file.try_clone().ok()?, asset)?;
            pins.push(file);
        }
    }
    // Only the private, verified files reach synchronous model creation.
    // No path from the external directory participates in runtime discovery.
    let result = load(&staging.0);
    #[cfg(windows)]
    drop(pins);
    staging.cleanup().ok()?;
    staging.0.clear();
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn file_lists_match_the_pinned_manifest() {
        let manifest = serde_json::from_str::<Value>(ASSETS).unwrap();
        let mut packs = 0;
        for (id, assets) in manifest.as_object().unwrap() {
            let Some(assets) = assets.as_array().filter(|_| id != "runtime") else {
                continue;
            };
            packs += 1;
            let mut pinned: Vec<_> = assets
                .iter()
                .map(|asset| asset.get("name").and_then(Value::as_str).unwrap())
                .collect();
            let (key, files) = source(id).unwrap();
            let mut files = files.to_vec();
            pinned.sort_unstable();
            files.sort_unstable();
            assert_eq!(files, pinned, "{id}");
            assert_eq!(
                key,
                format!(
                    "BIGBUD_TTS_EXTERNAL_{}",
                    id.to_uppercase().replace('-', "_")
                )
            );
        }
        assert!(packs >= 5);
    }

    #[test]
    fn isolates_external_files_and_cleans_after_load() {
        let source = Staging::create(FILES).unwrap();
        let assets = FILES
            .iter()
            .map(|name| {
                fs::write(source.0.join(name), b"abc").unwrap();
                serde_json::json!({
                    "name": name, "bytes": 3,
                    "sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
                })
            })
            .collect::<Vec<_>>();
        let path = external(&source.0, &assets, FILES, |dir| {
            assert_ne!(dir, source.0);
            fs::write(source.0.join("voices.bin"), b"bad").unwrap();
            assert_eq!(fs::read(dir.join("voices.bin")).unwrap(), b"abc");
            Some(dir.to_owned())
        })
        .unwrap();
        assert!(!path.exists());
        assert!(external(&source.0, &assets, FILES, |_| Some(())).is_none());
    }
}
