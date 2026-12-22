use super::discover::Layout;
use crate::context::Context;
use crate::evidence::{file_identity, is_component, read_json, read_text};
use crate::protocol::{ReleaseFormat, UpdateStyle};
use crate::version;
use std::path::{Path, PathBuf};

const CHANNEL: &str = "muse-stable";

/// Muse's launcher script keeps its own records and its program beside itself.
pub(super) fn discover(context: &Context, target: &Path) -> Option<Result<Layout, &'static str>> {
    let folder = context.in_home(".local/bin")?.canonicalize().ok()?;
    (target == folder.join("muse")).then(|| prove(target, &folder))
}

fn prove(launcher: &Path, folder: &Path) -> Result<Layout, &'static str> {
    let script = read_text(launcher).ok_or("unknown_installer")?;
    if !script.starts_with("#!")
        || !script.contains("MUSE_LAUNCHER_INSTALL")
        || !script.contains("https://api.meta.ai/muse-code/channels/")
    {
        return Err("unknown_installer");
    }
    let version = read_text(&folder.join(".muse-version"))
        .map(|text| text.trim().to_owned())
        .filter(|version| is_component(version) && version::is_stable(version))
        .ok_or("unknown_installer")?;
    let channel = read_json(&folder.join(".muse-release-info.json"))
        .and_then(|info| info.get("channel")?.as_str().map(str::to_owned))
        .ok_or("unknown_installer")?;
    if channel != CHANNEL {
        return Err("custom_channel");
    }
    let program = program(folder, &version);
    let identity = file_identity(&program).ok_or("unknown_installer")?;
    Ok(Layout {
        source: "vendor:muse",
        evidence: vec![crate::evidence::digest(script.as_bytes()), identity],
        version,
        channel,
        root: folder.to_path_buf(),
        // The updater deletes the previous program file, so nothing is left side by side.
        style: UpdateStyle::InPlace,
        reason: None,
        release: Some((
            format!("https://api.meta.ai/muse-code/channels/{CHANNEL}"),
            ReleaseFormat::Json,
        )),
        updates_disabled: false,
    })
}

pub(super) fn program(folder: &Path, version: &str) -> PathBuf {
    folder.join(format!("muse-bin-{version}"))
}
