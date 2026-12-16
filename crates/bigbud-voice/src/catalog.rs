#[path = "catalog.discovery.rs"]
pub mod discovery;
#[path = "catalog.profile.rs"]
mod profile;
pub(crate) use profile::{HintProfile, LanguageRank, Metadata, Ranking, valid_language};

use sha2::{Digest, Sha256};
use std::io::{self, Read};
use std::path::Path;

#[derive(Clone, Debug)]
pub struct Artifact {
    pub id: &'static str,
    pub repository: &'static str,
    pub revision: &'static str,
    pub filename: &'static str,
    pub bytes: u64,
    pub sha256: &'static str,
    pub architecture: &'static str,
    pub variant: &'static str,
    pub(crate) metadata: Metadata,
}

impl Artifact {
    pub fn engine_id(&self) -> &'static str {
        self.metadata.engine_id
    }

    pub fn is_detector(&self) -> bool {
        self.architecture == "silero_vad"
    }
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
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 128 * 1024];
    let mut remaining = bytes;
    while remaining > 0 {
        let n = reader.read(&mut buffer)?;
        if n == 0 || n as u64 > remaining {
            return Err(VerificationError::Integrity);
        }
        hash.update(buffer.get(..n).ok_or(VerificationError::Integrity)?);
        remaining -= n as u64;
    }
    if reader.read(&mut [0])? != 0 {
        return Err(VerificationError::Integrity);
    }
    let sha256 = format!("{:x}", hash.finalize());
    catalog
        .iter()
        .find(|entry| entry.bytes == bytes && entry.sha256 == sha256)
        .ok_or(VerificationError::Integrity)
}

pub(crate) fn reserved_device_name(stem: &str) -> bool {
    let device = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    matches!(
        device.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || (device.len() == 4
        && (device.starts_with("COM") || device.starts_with("LPT"))
        && device
            .as_bytes()
            .get(3)
            .is_some_and(|byte| matches!(byte, b'1'..=b'9')))
}

fn valid_filename(filename: &str) -> bool {
    let Some((stem, extension)) = filename.rsplit_once('.') else {
        return false;
    };
    let mut bytes = filename.bytes();
    let Some(first) = bytes.next() else {
        return false;
    };
    if !(first.is_ascii_alphanumeric() || matches!(first, b'_' | b'-'))
        || !bytes.all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
        || stem.len() < 2
        || !matches!(extension, "gguf" | "bin")
    {
        return false;
    }
    !reserved_device_name(stem)
}

pub(crate) fn valid_repository(repository: &str) -> bool {
    let mut parts = repository.split('/');
    let Some(owner) = parts.next() else {
        return false;
    };
    let Some(name) = parts.next() else {
        return false;
    };
    !owner.is_empty()
        && owner
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
        && !name.is_empty()
        && !matches!(name, "." | "..")
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
        && parts.next().is_none()
}

pub fn validate_catalog(catalog: &[Artifact]) -> Result<(), String> {
    let mut ids = std::collections::HashSet::new();
    let mut digests = std::collections::HashSet::new();
    let mut detectors = 0;
    for artifact in catalog {
        if artifact.id.is_empty()
            || artifact.id.len() > 128
            || !artifact
                .id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
            || reserved_device_name(artifact.id)
            || !ids.insert(artifact.id.to_ascii_lowercase())
        {
            return Err(format!("invalid or duplicate artifact id: {}", artifact.id));
        }
        if !valid_repository(artifact.repository)
            || !valid_filename(artifact.filename)
            || artifact.architecture.is_empty()
            || artifact.variant.is_empty()
        {
            return Err(format!("invalid pin path for {}", artifact.id));
        }
        if artifact.revision.len() != 40
            || !artifact
                .revision
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            || artifact.sha256.len() != 64
            || !artifact
                .sha256
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            || artifact.bytes == 0
            || artifact.bytes >= 4_000_000_000
            || !digests.insert(artifact.sha256)
        {
            return Err(format!(
                "invalid or duplicate content pin for {}",
                artifact.id
            ));
        }
        if artifact.is_detector() != (artifact.id == "speech-detector")
            || (artifact.is_detector() && artifact.variant != "silero-vad-v6.2")
        {
            return Err(format!("invalid detector profile for {}", artifact.id));
        }
        if artifact.is_detector() {
            detectors += 1;
            if artifact.metadata.live
                || !artifact.metadata.languages.is_empty()
                || artifact.metadata.auto
                || artifact.metadata.ranking.default != 10
                || !artifact.metadata.ranking.regional.is_empty()
            {
                return Err(format!("invalid detector metadata for {}", artifact.id));
            }
        }
        if !artifact.metadata.is_valid() {
            return Err(format!("invalid metadata for {}", artifact.id));
        }
    }
    if detectors != 1 {
        return Err("catalogue must contain exactly one detector".to_owned());
    }
    Ok(())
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
#[path = "catalog.test.rs"]
mod tests;
