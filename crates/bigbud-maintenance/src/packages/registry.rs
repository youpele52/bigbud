//! The public npm registry's answer for one exact package.

use crate::context::Context;
use crate::protocol::InstallerKind;
use crate::version;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

const REGISTRY: &str = "https://registry.npmjs.org/";

pub(crate) fn latest_url(package: &str) -> String {
    format!("{REGISTRY}{}/latest", package.replace('/', "%2F"))
}

/// The version and integrity of the latest release, when both belong to `package`.
pub(crate) fn latest(package: &str, metadata: &str) -> Result<(String, String), &'static str> {
    let item: Value = serde_json::from_str(metadata).map_err(|_| "release_malformed")?;
    let text = |pointer: &str| item.pointer(pointer).and_then(Value::as_str);
    let version = text("/version")
        .filter(|version| version::is_stable(version))
        .ok_or("release_malformed")?;
    let integrity = text("/dist/integrity")
        .filter(|value| is_sha512(value))
        .ok_or("release_unverified")?;
    if text("/name") != Some(package)
        || !text("/dist/tarball").is_some_and(|url| is_tarball(url, package, version))
    {
        return Err("release_unverified");
    }
    Ok((version.to_owned(), integrity.to_owned()))
}

/// SHA-512 encodes 64 bytes as 86 base64 symbols and two padding bytes.
pub(super) fn is_sha512(value: &str) -> bool {
    value
        .strip_prefix("sha512-")
        .and_then(|value| value.strip_suffix("=="))
        .is_some_and(|data| {
            data.len() == 86
                && matches!(data.bytes().last(), Some(b'A' | b'Q' | b'g' | b'w'))
                && data
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/'))
        })
}

pub(super) fn is_tarball(url: &str, package: &str, version: &str) -> bool {
    let name = package.rsplit_once('/').map_or(package, |(_, name)| name);
    let file = format!("/-/{name}-{version}.tgz");
    [package.to_owned(), package.replace('/', "%2f")]
        .iter()
        .any(|package| url.eq_ignore_ascii_case(&format!("{REGISTRY}{package}{file}")))
}

/// Whether the user's settings for this installer take the package from somewhere else.
pub(super) fn is_replaced(
    context: &Context,
    installer: InstallerKind,
    prefix: &Path,
    package: &str,
) -> bool {
    if own_settings(context, installer)
        .iter()
        .filter_map(|path| fs::read_to_string(path).ok())
        .any(|settings| names_other_registry(&settings))
    {
        return true;
    }
    let scoped = package
        .split_once('/')
        .map(|(scope, _)| format!("{scope}:registry"));
    [context.in_home(".npmrc"), Some(prefix.join("etc/npmrc"))]
        .into_iter()
        .flatten()
        .filter_map(|path| fs::read_to_string(path).ok())
        .any(|settings| {
            settings
                .lines()
                .filter_map(|line| line.split_once('='))
                .filter(|(key, _)| {
                    key.trim() == "registry" || Some(key.trim()) == scoped.as_deref()
                })
                .any(|(_, url)| {
                    let url = url.trim().trim_matches(['"', '\'']);
                    url.trim_end_matches('/') != REGISTRY.trim_end_matches('/')
                })
        })
}

/// Settings files that only this manager reads, beside the `.npmrc` they all share.
fn own_settings(context: &Context, installer: InstallerKind) -> Vec<PathBuf> {
    let config: Vec<PathBuf> = [
        context.env.get("XDG_CONFIG_HOME").map(PathBuf::from),
        context.in_home(".config"),
        context.in_home("Library/Preferences"),
    ]
    .into_iter()
    .flatten()
    .collect();
    let home = context.in_home("");
    match installer {
        InstallerKind::GlobalPnpm => config
            .iter()
            .flat_map(|folder| ["pnpm/rc", "pnpm/config.yaml"].map(|name| folder.join(name)))
            .collect(),
        InstallerKind::GlobalBun => config
            .iter()
            .chain(&home)
            .map(|folder| folder.join(".bunfig.toml"))
            .collect(),
        InstallerKind::GlobalYarn => home.iter().map(|home| home.join(".yarnrc")).collect(),
        _ => Vec::new(),
    }
}

/// These files have three different formats. Any address in them that is neither a proxy nor the
/// public registry counts, because updating from the wrong source is worse than not updating.
fn names_other_registry(settings: &str) -> bool {
    settings
        .lines()
        .map(str::trim)
        .filter(|line| !line.starts_with(['#', ';']) && !line.contains("proxy"))
        .flat_map(|line| line.split(['"', '\'', ' ', '=', ',']))
        .filter_map(|word| word.split_once("://"))
        .any(|(_, rest)| {
            let host = rest.split('/').next().unwrap_or(rest);
            !matches!(host, "registry.npmjs.org" | "registry.yarnpkg.com")
        })
}
