#[path = "catalog.discovery.rs"]
pub mod discovery;

#[path = "catalog.sha256.rs"]
mod sha256;
use std::fmt::Write;
use std::io::{self, Read};
use std::path::Path;

#[derive(Debug)]
pub struct Artifact {
    pub id: &'static str,
    pub repository: &'static str,
    pub revision: &'static str,
    pub filename: &'static str,
    pub bytes: u64,
    pub sha256: &'static str,
    pub architecture: &'static str,
    pub variant: &'static str,
}

#[derive(Debug, thiserror::Error)]
pub enum VerificationError {
    #[error("Could not read the model")]
    Read(#[from] io::Error),
    #[error("Not a supported model file")]
    Unsupported,
    #[error("Model content does not match the catalog")]
    Integrity,
}

fn identify(
    mut reader: impl Read,
    bytes: u64,
    catalog: &[Artifact],
) -> Result<&Artifact, VerificationError> {
    if !catalog.iter().any(|entry| entry.bytes == bytes) {
        return Err(VerificationError::Unsupported);
    }
    let sha256 = digest(&mut reader, bytes)?;
    catalog
        .iter()
        .find(|entry| entry.bytes == bytes && entry.sha256 == sha256)
        .ok_or(VerificationError::Integrity)
}

pub(crate) fn digest(mut reader: impl Read, bytes: u64) -> Result<String, VerificationError> {
    let mut hash = sha256::Hash::new()?;
    let mut buffer = vec![0; 128 * 1024];
    let mut remaining = bytes;
    while remaining > 0 {
        let n = reader.read(&mut buffer)?;
        if n == 0 || n as u64 > remaining {
            return Err(VerificationError::Integrity);
        }
        hash.update(buffer.get(..n).ok_or(VerificationError::Integrity)?)?;
        remaining -= n as u64;
    }
    if reader.read(&mut [0])? != 0 {
        return Err(VerificationError::Integrity);
    }
    let mut sha256 = String::with_capacity(64);
    for byte in hash.finish()? {
        write!(sha256, "{byte:02x}").map_err(io::Error::other)?;
    }
    Ok(sha256)
}

pub fn verify(path: &Path) -> Result<&'static Artifact, VerificationError> {
    let file = std::fs::File::open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(VerificationError::Unsupported);
    }
    identify(file, metadata.len(), super::artifacts::ARTIFACTS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::artifacts::ARTIFACTS;
    use std::collections::HashSet;

    #[test]
    fn catalog_has_unique_content_and_one_detector() {
        let mut ids = HashSet::new();
        let mut hashes = HashSet::new();
        assert_eq!(
            ARTIFACTS
                .iter()
                .filter(|a| a.id != "speech-detector")
                .count(),
            22
        );
        assert_eq!(
            ARTIFACTS
                .iter()
                .filter(|a| a.architecture == "silero_vad")
                .count(),
            1
        );
        assert!(
            ARTIFACTS.iter().any(|entry| {
                entry.id == "speech-detector" && entry.variant == "silero-vad-v6.2"
            })
        );
        for entry in ARTIFACTS {
            assert!(ids.insert(entry.id));
            assert!(hashes.insert(entry.sha256));
            assert_eq!(entry.sha256.len(), 64);
            assert_eq!(entry.revision.len(), 40);
            assert!(
                entry
                    .sha256
                    .bytes()
                    .chain(entry.revision.bytes())
                    .all(|b| b.is_ascii_hexdigit())
            );
            assert!(!entry.filename.contains(['/', '\\']));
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
        };
        let entries = [
            fixture("first", "invalid"),
            fixture(
                "second",
                "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            ),
        ];
        assert!(matches!(identify(&b"abc"[..],3,&entries),Ok(a) if a.id=="second"));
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
}
