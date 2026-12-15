use super::valid_sha512_integrity;
use std::fs;
use std::path::{Component, Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::protocol::{InstallationProof, InstallerKind, ToolId};

const MAX_EVIDENCE_BYTES: u64 = 8 * 1024 * 1024;
const SOURCE: &str = "https://registry.npmjs.org/";
const OWNERSHIP_KNOWN: &str = "npm_global_install_lock_v1";
const OWNERSHIP_UNKNOWN: &str = "npm_global_install_unknown_v1";

struct PackageSpec {
    tool: ToolId,
    package: &'static str,
    bin: &'static str,
}

const SUPPORTED: [PackageSpec; 5] = [
    PackageSpec {
        tool: ToolId::Pi,
        package: "@earendil-works/pi-coding-agent",
        bin: "pi",
    },
    PackageSpec {
        tool: ToolId::Codex,
        package: "@openai/codex",
        bin: "codex",
    },
    PackageSpec {
        tool: ToolId::ClaudeCode,
        package: "@anthropic-ai/claude-code",
        bin: "claude",
    },
    PackageSpec {
        tool: ToolId::OpenCode,
        package: "@opencode/cli",
        bin: "opencode",
    },
    PackageSpec {
        tool: ToolId::Copilot,
        package: "@github/copilot",
        bin: "copilot",
    },
];

pub(super) fn package_for_tool(tool: &ToolId) -> Option<&'static str> {
    SUPPORTED
        .iter()
        .find(|spec| &spec.tool == tool)
        .map(|spec| spec.package)
}

pub fn discover(
    tool: ToolId,
    launcher: &Path,
    manager: &Path,
) -> Result<InstallationProof, &'static str> {
    let spec = SUPPORTED
        .iter()
        .find(|spec| spec.tool == tool)
        .ok_or("no global npm adapter is qualified for this tool")?;
    if !launcher.is_absolute() || !manager.is_absolute() {
        return Err("selected launcher and manager paths must be absolute");
    }
    let launcher_target =
        fs::canonicalize(launcher).map_err(|_| "selected npm launcher cannot be resolved")?;
    let manager =
        fs::canonicalize(manager).map_err(|_| "selected npm manager cannot be resolved")?;
    let manager_package = manager
        .parent()
        .and_then(Path::parent)
        .ok_or("npm manager package directory is unavailable")?;
    if manager.file_name().and_then(|name| name.to_str()) != Some("npm-cli.js")
        || manager
            .parent()
            .and_then(Path::file_name)
            .and_then(|name| name.to_str())
            != Some("bin")
        || manager_package.file_name().and_then(|name| name.to_str()) != Some("npm")
    {
        return Err("selected manager must be npm's canonical npm-cli.js");
    }
    let manager_json = read_bounded(&manager_package.join("package.json"))?;
    let manager_record: serde_json::Value = serde_json::from_slice(&manager_json)
        .map_err(|_| "npm manager package record is malformed")?;
    if manager_record
        .get("name")
        .and_then(serde_json::Value::as_str)
        != Some("npm")
        || manager_record
            .get("version")
            .and_then(serde_json::Value::as_str)
            .is_none()
    {
        return Err("selected npm manager package identity or version is missing");
    }
    let manager_bytes = read_bounded(&manager)?;
    let manager_identity = digest_pair(&manager_json, &manager_bytes);

    let (prefix, root, package_dir) = global_package_paths(&launcher_target, spec.package)?;
    let package_real = fs::canonicalize(&package_dir)
        .map_err(|_| "selected package is not installed under the npm global root")?;
    if !package_real.starts_with(&root) {
        return Err("selected npm package escapes the global node_modules root");
    }
    let package_json = read_bounded(&package_real.join("package.json"))?;
    let package_record: serde_json::Value = serde_json::from_slice(&package_json)
        .map_err(|_| "selected npm package record is malformed")?;
    if package_record
        .get("name")
        .and_then(serde_json::Value::as_str)
        != Some(spec.package)
    {
        return Err("installed npm package name does not match the selected tool");
    }
    let version = package_record
        .get("version")
        .and_then(serde_json::Value::as_str)
        .ok_or("installed npm package version is missing")?;
    validate_stable_version(version)?;
    let bin_path = package_bin(&package_record, spec.bin)?;
    let expected_target = fs::canonicalize(package_real.join(bin_path))
        .map_err(|_| "selected npm package executable is unavailable")?;
    let target_metadata = fs::metadata(&expected_target)
        .map_err(|_| "selected npm package executable is unavailable")?;
    if !target_metadata.is_file()
        || launcher_target != expected_target
        || !launcher_target.starts_with(&package_real)
    {
        return Err("selected launcher does not resolve to the selected global npm package");
    }

    let lock_path = root.join(".package-lock.json");
    let lock_data = read_bounded_optional(&lock_path)?;
    let (ownership_proof, source, pinned) = match lock_data.as_deref() {
        Some(bytes) => match lock_evidence(bytes, spec.package, version) {
            Some(_) => (OWNERSHIP_KNOWN, Some(SOURCE.to_owned()), false),
            None => (OWNERSHIP_UNKNOWN, None, true),
        },
        None => (OWNERSHIP_UNKNOWN, None, true),
    };
    let lock_digest = lock_data
        .as_deref()
        .map(digest)
        .unwrap_or_else(|| "missing".to_owned());
    let package_digest = digest(&package_json);
    let material = format!(
        "{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}",
        prefix.display(),
        root.display(),
        launcher.display(),
        launcher_target.display(),
        manager.display(),
        manager_identity,
        spec.package,
        version,
        package_digest,
        lock_digest
    );
    let evidence_digest = digest(material.as_bytes());
    Ok(InstallationProof {
        installation_id: format!(
            "npm:{}:{}",
            digest(prefix.to_string_lossy().as_bytes()),
            spec.package
        ),
        tool,
        installer: InstallerKind::GlobalNpm,
        launcher_path: launcher.to_string_lossy().into_owned(),
        canonical_target: launcher_target.to_string_lossy().into_owned(),
        observed_version: Some(version.to_owned()),
        package_id: Some(spec.package.to_owned()),
        manager_path: Some(manager.to_string_lossy().into_owned()),
        manager_identity: Some(manager_identity),
        source,
        scope: Some("global_npm".to_owned()),
        prefix: Some(prefix.to_string_lossy().into_owned()),
        channel: Some("latest".to_owned()),
        pinned,
        ownership_proof: ownership_proof.to_owned(),
        evidence_digest,
    })
}

pub(super) fn revalidate(proof: &InstallationProof) -> Result<(), &'static str> {
    if proof.installer != InstallerKind::GlobalNpm
        || proof.pinned
        || proof.ownership_proof != OWNERSHIP_KNOWN
    {
        return Err("npm installation has unknown ownership or is check-only");
    }
    let actual = discover(
        proof.tool.clone(),
        Path::new(&proof.launcher_path),
        Path::new(
            proof
                .manager_path
                .as_deref()
                .ok_or("npm manager path is missing")?,
        ),
    )?;
    if actual.evidence_digest != proof.evidence_digest
        || actual.installation_id != proof.installation_id
        || actual.launcher_path != proof.launcher_path
        || actual.canonical_target != proof.canonical_target
        || actual.package_id != proof.package_id
        || actual.source != proof.source
        || actual.prefix != proof.prefix
        || actual.scope != proof.scope
        || actual.channel != proof.channel
        || actual.pinned != proof.pinned
        || actual.ownership_proof != proof.ownership_proof
        || actual.observed_version != proof.observed_version
        || actual.manager_path != proof.manager_path
        || actual.manager_identity != proof.manager_identity
    {
        return Err("global npm installation evidence changed; rediscover before checking");
    }
    Ok(())
}

fn global_package_paths(
    target: &Path,
    package: &str,
) -> Result<(PathBuf, PathBuf, PathBuf), &'static str> {
    let mut segments = package.split('/');
    let scope = segments.next().ok_or("npm package scope is missing")?;
    let name = segments.next().ok_or("npm package name is missing")?;
    if !scope.starts_with('@') || segments.next().is_some() {
        return Err("supported npm package identity is malformed");
    }
    for package_dir in target.ancestors() {
        if package_dir.file_name().and_then(|part| part.to_str()) != Some(name) {
            continue;
        }
        let scope_dir = package_dir.parent();
        let node_modules = scope_dir.and_then(Path::parent);
        let lib = node_modules.and_then(Path::parent);
        if scope_dir
            .and_then(Path::file_name)
            .and_then(|part| part.to_str())
            == Some(scope)
            && node_modules
                .and_then(Path::file_name)
                .and_then(|part| part.to_str())
                == Some("node_modules")
            && lib.and_then(Path::file_name).and_then(|part| part.to_str()) == Some("lib")
            && package_dir.join("package.json").is_file()
        {
            let root = node_modules
                .ok_or("npm global root is unavailable")?
                .to_path_buf();
            let prefix = lib
                .and_then(Path::parent)
                .ok_or("npm global prefix is unavailable")?
                .to_path_buf();
            return Ok((prefix, root, package_dir.to_path_buf()));
        }
    }
    Err("canonical launcher is not under prefix/lib/node_modules for the selected package")
}

fn package_bin<'a>(record: &'a serde_json::Value, expected: &str) -> Result<&'a str, &'static str> {
    let bin = record
        .get("bin")
        .ok_or("npm package executable mapping is missing")?;
    let path = if let Some(path) = bin.as_str() {
        path
    } else {
        bin.get(expected)
            .and_then(serde_json::Value::as_str)
            .ok_or("npm package executable mapping does not match the tool")?
    };
    let relative = Path::new(path);
    if path.is_empty()
        || path.contains('\0')
        || relative.is_absolute()
        || relative
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err("npm package executable mapping is unsafe");
    }
    Ok(path)
}

fn lock_evidence(bytes: &[u8], package: &str, version: &str) -> Option<()> {
    let lock: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    if lock.get("lockfileVersion")?.as_u64()? < 2 {
        return None;
    }
    let key = format!("node_modules/{package}");
    let record = lock.get("packages")?.get(key.as_str())?;
    if record.get("version")?.as_str()? != version {
        return None;
    }
    let resolved = record.get("resolved")?.as_str()?;
    let integrity = record.get("integrity")?.as_str()?;
    if !valid_package_tarball_url(resolved, package, version) || !valid_sha512_integrity(integrity)
    {
        return None;
    }
    Some(())
}

pub(super) fn valid_package_tarball_url(url: &str, package: &str, version: &str) -> bool {
    let Some((scope, name)) = package.split_once('/') else {
        return false;
    };
    let plain = format!("{SOURCE}{package}/-/{name}-{version}.tgz");
    let encoded = format!("{SOURCE}{scope}%2f{name}/-/{name}-{version}.tgz");
    url == plain || url.eq_ignore_ascii_case(&encoded)
}

fn validate_stable_version(version: &str) -> Result<(), &'static str> {
    let parts: Vec<&str> = version.split('.').collect();
    if parts.len() != 3
        || parts.iter().any(|part| {
            part.is_empty()
                || (part.len() > 1 && part.starts_with('0'))
                || !part.bytes().all(|byte| byte.is_ascii_digit())
        })
    {
        return Err("npm package version is not a stable exact semantic version");
    }
    Ok(())
}

fn read_bounded(path: &Path) -> Result<Vec<u8>, &'static str> {
    let metadata = fs::symlink_metadata(path).map_err(|_| "npm evidence file is unavailable")?;
    if !metadata.file_type().is_file() || metadata.len() > MAX_EVIDENCE_BYTES {
        return Err("npm evidence file is not a bounded regular file");
    }
    fs::read(path).map_err(|_| "npm evidence file cannot be read")
}

fn read_bounded_optional(path: &Path) -> Result<Option<Vec<u8>>, &'static str> {
    match fs::symlink_metadata(path) {
        Ok(_) => read_bounded(path).map(Some),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("npm install lock evidence cannot be inspected"),
    }
}

fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn digest_pair(left: &[u8], right: &[u8]) -> String {
    let mut bytes = Vec::with_capacity(16 + left.len() + right.len());
    bytes.extend_from_slice(&(left.len() as u64).to_be_bytes());
    bytes.extend_from_slice(left);
    bytes.extend_from_slice(&(right.len() as u64).to_be_bytes());
    bytes.extend_from_slice(right);
    digest(&bytes)
}

#[cfg(test)]
#[path = "discovery.tests.rs"]
mod tests;

#[cfg(test)]
#[path = "discovery.fixture.rs"]
mod fixture_data;

#[cfg(test)]
pub(crate) use fixture_data::make as fixture;
