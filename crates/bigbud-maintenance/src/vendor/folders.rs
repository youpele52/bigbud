//! Vendors that keep each version in its own folder and point the launcher at one of them.

use super::discover::Layout;
use super::settings;
use crate::context::Context;
use crate::evidence::{file_identity, is_component, read_json, read_text};
use crate::packages::latest_url;
use crate::protocol::{ReleaseFormat, UpdateStyle};
use crate::version;
use std::path::Path;

/// `~/.local/share/claude/versions/<version>` is the program itself.
pub(super) fn claude(context: &Context, target: &Path) -> Option<Result<Layout, &'static str>> {
    let root = context
        .in_home(".local/share/claude/versions")?
        .canonicalize()
        .ok()?;
    if target.parent()? != root {
        return None;
    }
    let version = target.file_name()?.to_str()?;
    Some(
        settings::claude(context).and_then(|(channel, updates_disabled)| {
            Ok(Layout {
                release: Some((
                    format!("https://downloads.claude.ai/claude-code-releases/{channel}"),
                    ReleaseFormat::Text,
                )),
                channel,
                updates_disabled,
                ..side_by_side("vendor:claude", &root, version, target)?
            })
        }),
    )
}

/// `~/.local/share/devin/cli/_versions/<version>/bin/devin`, chosen by a `current` link.
pub(super) fn devin(context: &Context, target: &Path) -> Option<Result<Layout, &'static str>> {
    let root = context
        .in_home(".local/share/devin/cli/_versions")?
        .canonicalize()
        .ok()?;
    let version = folder_below(&root, target)?;
    if target != root.join(version).join("bin/devin") {
        return None;
    }
    Some(
        side_by_side("vendor:devin", &root, version, target).map(|layout| Layout {
            release: Some((
                "https://static.devin.ai/cli/current/manifest.json".to_owned(),
                ReleaseFormat::Json,
            )),
            ..layout
        }),
    )
}

/// `~/.local/share/cursor-agent/versions/<version>/cursor-agent`.
pub(super) fn cursor(context: &Context, target: &Path) -> Option<Result<Layout, &'static str>> {
    let root = context
        .in_home(".local/share/cursor-agent/versions")?
        .canonicalize()
        .ok()?;
    let version = folder_below(&root, target)?;
    if target != root.join(version).join("cursor-agent") {
        return None;
    }
    Some(
        file_identity(target)
            .ok_or("unknown_installer")
            .map(|identity| Layout {
                source: "vendor:cursor",
                version: version.to_owned(),
                channel: "unknown".to_owned(),
                root,
                evidence: vec![identity],
                style: UpdateStyle::SideBySide,
                // Nothing public states which version this user's channel would install.
                reason: Some("no_version_source"),
                release: None,
                updates_disabled: false,
            }),
    )
}

/// Grok Build 2.x (Cursor's CLI since 30 November 2026): its installer and `grok update` keep
/// `~/.grok/downloads/agent-host-<version>-<platform>` behind `~/.grok/bin/agent-host`, which
/// `grok`, `agent`, `gork` and `agent-host` in `~/.local/bin` all reach. The stable feed's
/// `latest` file names the version it would install; an alpha feed is not followed.
pub(super) fn grok(context: &Context, target: &Path) -> Option<Result<Layout, &'static str>> {
    let root = context.in_home(".grok/downloads")?.canonicalize().ok()?;
    if target.parent()? != root {
        return None;
    }
    let version = grok_version(target.file_name()?.to_str()?)?;
    let config = context
        .in_home(".grok/config.toml")
        .and_then(|path| read_text(&path));
    // The installer records the feed as `[cli] channel`; only the stable `unified` feed's
    // `latest` file is followed. No config, or no channel, means the installer's default.
    if config
        .as_deref()
        .and_then(grok_channel)
        .is_some_and(|channel| channel != "unified")
    {
        return Some(Err("custom_channel"));
    }
    Some(
        side_by_side("vendor:grok", &root, version, target).map(|layout| Layout {
            release: Some((
                "https://x.ai/cli/unified/latest".to_owned(),
                ReleaseFormat::Text,
            )),
            ..layout
        }),
    )
}

/// The `channel` key of the `[cli]` table in Grok's `config.toml`, read line by line (the
/// installer itself edits the file that way and refuses dotted keys or inline tables).
pub(super) fn grok_channel(config: &str) -> Option<&str> {
    let mut in_cli = false;
    for line in config.lines().map(str::trim) {
        if line.starts_with('[') {
            in_cli = line == "[cli]";
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        if in_cli && key.trim() == "channel" {
            let value = value.split('#').next()?.trim();
            return Some(value.trim_matches(|c| c == '"' || c == '\''));
        }
    }
    None
}

/// `agent-host-2.0.25-macos-aarch64` (or `….exe`) → `2.0.25`.
pub(super) fn grok_version(file_name: &str) -> Option<&str> {
    let rest = file_name.strip_prefix("agent-host-")?;
    let rest = rest.strip_suffix(".exe").unwrap_or(rest);
    let (rest, _arch) = rest.rsplit_once('-')?;
    let (version, os) = rest.rsplit_once('-')?;
    matches!(os, "macos" | "linux" | "windows").then_some(version)
}

/// `~/.pi/agent/install/releases/<version>`, chosen by a `current-version` file.
pub(super) fn pi(context: &Context, target: &Path) -> Option<Result<Layout, &'static str>> {
    let agent = context.in_home(".pi/agent")?.canonicalize().ok()?;
    if target != agent.join("bin/pi") {
        return None;
    }
    let install = agent.join("install");
    let prove = || {
        let record = read_json(&install.join("managed-install.json")).ok_or("unknown_installer")?;
        let text = |key: &str| record.get(key).and_then(serde_json::Value::as_str);
        if text("kind") != Some("pi-managed-install")
            || text("layout") != Some("releases-v1")
            || record.get("schemaVersion").and_then(|value| value.as_u64()) != Some(1)
        {
            return Err("unknown_installer");
        }
        let version = read_text(&install.join("current-version")).ok_or("unknown_installer")?;
        let version = version.trim();
        let root = install.join("releases");
        let package = root.join(version).join("package.json");
        if !is_component(version) || !package.is_file() {
            return Err("unknown_installer");
        }
        Ok(Layout {
            release: Some((
                latest_url("@earendil-works/pi-coding-agent"),
                ReleaseFormat::Json,
            )),
            ..side_by_side("vendor:pi", &root, version, &package)?
        })
    };
    Some(prove())
}

fn folder_below<'a>(root: &Path, target: &'a Path) -> Option<&'a str> {
    target
        .strip_prefix(root)
        .ok()?
        .components()
        .next()?
        .as_os_str()
        .to_str()
}

fn side_by_side(
    source: &'static str,
    root: &Path,
    version: &str,
    file: &Path,
) -> Result<Layout, &'static str> {
    if !is_component(version) || !version::is_stable(version) {
        return Err("custom_channel");
    }
    Ok(Layout {
        source,
        version: version.to_owned(),
        channel: "latest".to_owned(),
        root: root.to_path_buf(),
        evidence: vec![file_identity(file).ok_or("unknown_installer")?],
        style: UpdateStyle::SideBySide,
        reason: None,
        release: None,
        updates_disabled: false,
    })
}
