use super::valid_sha512_integrity;
use crate::protocol::{Candidate, InstallationProof};

use super::discovery;

const REGISTRY: &str = "https://registry.npmjs.org/";
const MAX_REGISTRY_BYTES: usize = 256 * 1024;

pub fn latest(proof: &InstallationProof, data: &[u8]) -> Result<Option<Candidate>, &'static str> {
    if data.is_empty() || data.len() > MAX_REGISTRY_BYTES {
        return Err("pinned npm registry response is empty or oversized");
    }
    discovery::revalidate_observation(proof)?;
    let provenance_matches = match proof.ownership_proof.as_str() {
        "npm_global_install_lock_v1" => !proof.pinned && proof.source.as_deref() == Some(REGISTRY),
        "npm_global_install_unknown_v1" | "npm_global_install_invalid_lock_v1" => {
            proof.pinned && proof.source.is_none()
        }
        _ => false,
    };
    if !provenance_matches {
        return Err("npm installation source or ownership evidence is invalid");
    }
    let package = discovery::package_for_tool(&proof.tool)
        .ok_or("no npm registry candidate adapter is qualified for this tool")?;
    if proof.package_id.as_deref() != Some(package) {
        return Err("npm proof package identity does not match the selected tool");
    }
    let metadata: serde_json::Value =
        serde_json::from_slice(data).map_err(|_| "pinned npm registry JSON is malformed")?;
    if metadata.get("name").and_then(serde_json::Value::as_str) != Some(package) {
        return Err("npm registry package name or scope does not match the selected tool");
    }
    let version = metadata
        .get("version")
        .and_then(serde_json::Value::as_str)
        .ok_or("npm registry metadata has no exact version")?;
    let candidate_version = parse_stable_version(version)?;
    let installed = proof
        .observed_version
        .as_deref()
        .ok_or("installed npm package version is missing")?;
    let is_newer = candidate_version > parse_stable_version(installed)?;
    let integrity = metadata
        .get("dist")
        .and_then(|dist| dist.get("integrity"))
        .and_then(serde_json::Value::as_str)
        .ok_or("npm registry metadata has no dist.integrity")?;
    if !valid_sha512_integrity(integrity) {
        return Err("npm registry dist.integrity is not valid SHA-512 SRI");
    }
    let tarball = metadata
        .get("dist")
        .and_then(|dist| dist.get("tarball"))
        .and_then(serde_json::Value::as_str)
        .ok_or("npm registry metadata has no tarball URL")?;
    if !discovery::valid_package_tarball_url(tarball, package, version) {
        return Err("npm registry tarball URL does not match the exact scoped package and version");
    }
    if !is_newer {
        return Ok(None);
    }
    Ok(Some(Candidate {
        version: version.to_owned(),
        digest: integrity.to_owned(),
        source: REGISTRY.to_owned(),
        channel: "latest".to_owned(),
        compatible: false,
        pinned: false,
        exact_package_id: Some(package.to_owned()),
    }))
}

fn parse_stable_version(version: &str) -> Result<(u64, u64, u64), &'static str> {
    let mut parts = version.split('.');
    let major = parse_component(parts.next())?;
    let minor = parse_component(parts.next())?;
    let patch = parse_component(parts.next())?;
    if parts.next().is_some() {
        return Err("npm version must be an exact stable semantic version");
    }
    Ok((major, minor, patch))
}

fn parse_component(part: Option<&str>) -> Result<u64, &'static str> {
    let value = part.ok_or("npm version must be an exact stable semantic version")?;
    if value.is_empty()
        || (value.len() > 1 && value.starts_with('0'))
        || !value.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err("npm version must be an exact stable semantic version");
    }
    value
        .parse()
        .map_err(|_| "npm version component is out of range")
}

#[cfg(test)]
#[path = "metadata.tests.rs"]
mod tests;
