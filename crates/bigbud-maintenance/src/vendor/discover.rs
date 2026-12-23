use super::binary::own_binary;
use super::{folders, muse, settings};
use crate::context::Context;
use crate::evidence::digest_of;
use crate::packages::latest_url;
use crate::probe;
use crate::protocol::{
    IdentifyInput, InstallationProof, InstallerKind, ReleaseFormat, ToolId, UpdateStyle,
};
use crate::route::{Found, Release};
use crate::version;
use std::path::{Path, PathBuf};

const OMP_PACKAGE: &str = "node_modules/@oh-my-pi/pi-coding-agent/src/cli.ts";

/// What one vendor's own files say about an installation.
pub(super) struct Layout {
    pub source: &'static str,
    pub version: String,
    pub channel: String,
    pub root: PathBuf,
    pub evidence: Vec<String>,
    pub style: UpdateStyle,
    pub reason: Option<&'static str>,
    pub release: Option<Release>,
    pub updates_disabled: bool,
}

/// None when neither the launcher nor its folders match this vendor's known layout.
pub(crate) fn discover(
    context: &Context,
    input: &IdentifyInput,
    target: &Path,
) -> Option<Result<Found, &'static str>> {
    let launcher = Path::new(&input.launcher_path);
    let layout = match input.tool {
        ToolId::ClaudeCode => at(context, launcher, "claude")
            .then(|| folders::claude(context, target))
            .flatten(),
        ToolId::Devin => at(context, launcher, "devin")
            .then(|| folders::devin(context, target))
            .flatten(),
        ToolId::Cursor => ["cursor-agent", "agent", "grok", "gork", "agent-host"]
            .into_iter()
            .any(|name| at(context, launcher, name))
            .then(|| folders::grok(context, target).or_else(|| folders::cursor(context, target)))
            .flatten(),
        ToolId::Pi => folders::pi(context, target),
        ToolId::MuseCode => muse::discover(context, target),
        ToolId::Antigravity | ToolId::Copilot | ToolId::OpenCode | ToolId::OhMyPi => {
            single(context, input.tool, launcher, target)
        }
        _ => None,
    }?;
    Some(layout.and_then(|layout| prove(input, target, layout)))
}

fn at(context: &Context, launcher: &Path, name: &str) -> bool {
    context
        .in_home(".local/bin")
        .is_some_and(|folder| launcher == folder.join(name))
}

fn prove(input: &IdentifyInput, target: &Path, layout: Layout) -> Result<Found, &'static str> {
    let manual = layout.reason == Some("manual_installer");
    let evidence_digest = digest_of(&(
        &input.launcher_path,
        target,
        &layout.version,
        &layout.channel,
        &layout.evidence,
    ))?;
    Ok(Found {
        label: if manual {
            "Package manager"
        } else {
            "Vendor installer"
        },
        reason: layout.reason,
        release: layout.release,
        updates_disabled: layout.updates_disabled,
        proof: InstallationProof {
            installation_id: input.installation_id.clone(),
            tool: input.tool,
            installer: if manual {
                InstallerKind::Unsupported
            } else {
                InstallerKind::Native
            },
            launcher_path: input.launcher_path.clone(),
            canonical_target: target.to_string_lossy().into_owned(),
            observed_version: Some(layout.version),
            package_id: Some(name(input.tool).to_owned()),
            manager_path: Some(input.launcher_path.clone()),
            manager_identity: Some(layout.source.to_owned()),
            source: Some(layout.source.to_owned()),
            scope: Some("user_home".to_owned()),
            prefix: Some(layout.root.to_string_lossy().into_owned()),
            channel: Some(layout.channel),
            pinned: false,
            ownership_proof: "vendor_layout_v1".to_owned(),
            evidence_digest,
            update_style: Some(layout.style),
            user_command: None,
        },
    })
}

fn name(tool: ToolId) -> &'static str {
    match tool {
        ToolId::ClaudeCode => "Claude Code",
        ToolId::Devin => "Devin",
        ToolId::Cursor => "Cursor",
        ToolId::Pi => "Pi",
        ToolId::MuseCode => "Muse Code",
        ToolId::Antigravity => "Antigravity",
        ToolId::Copilot => "GitHub Copilot CLI",
        ToolId::OpenCode => "OpenCode",
        ToolId::OhMyPi => "oh-my-pi",
        _ => "Tool",
    }
}

/// Tools whose maker ships one program file and replaces it in place.
pub(crate) fn single_binary(proof: &InstallationProof) -> bool {
    proof.installer == InstallerKind::Native
        && proof.update_style == Some(UpdateStyle::InPlace)
        && proof.tool != ToolId::MuseCode
}

/// Every file an in-place update replaces.
pub(crate) fn files(proof: &InstallationProof) -> Vec<PathBuf> {
    let target = PathBuf::from(&proof.canonical_target);
    let program = (proof.tool == ToolId::MuseCode)
        .then(|| {
            Some(muse::program(
                target.parent()?,
                proof.observed_version.as_deref()?,
            ))
        })
        .flatten();
    std::iter::once(target).chain(program).collect()
}

fn single(
    context: &Context,
    tool: ToolId,
    launcher: &Path,
    target: &Path,
) -> Option<Result<Layout, &'static str>> {
    let (relative, source) = match tool {
        ToolId::Antigravity => (".local/bin/agy", "vendor:antigravity"),
        ToolId::Copilot => (".local/bin/copilot", "vendor:copilot"),
        ToolId::OpenCode => (".opencode/bin/opencode", "vendor:opencode"),
        ToolId::OhMyPi => (".local/bin/omp", "vendor:oh-my-pi"),
        _ => return None,
    };
    let selected = tool != ToolId::OhMyPi || context.find("omp").as_deref() == Some(launcher);
    if tool == ToolId::OhMyPi && selected && target.ends_with(OMP_PACKAGE) {
        // `omp update` may replace a package manager's launcher, so this copy is check-only.
        let identity = crate::evidence::file_identity(target)?;
        return Some(
            layout(context, tool, launcher, source, identity).map(|layout| Layout {
                reason: Some("manual_installer"),
                ..layout
            }),
        );
    }
    if launcher != context.in_home(relative)? {
        return None;
    }
    // `omp update` writes to the copy it finds on PATH, whichever one was started.
    let identity = selected
        .then(|| own_binary(launcher))
        .flatten()
        .ok_or("custom_location");
    Some(identity.and_then(|identity| layout(context, tool, launcher, source, identity)))
}

fn layout(
    context: &Context,
    tool: ToolId,
    launcher: &Path,
    source: &'static str,
    identity: String,
) -> Result<Layout, &'static str> {
    let version = probe::version(context, tool, launcher, context.limits.identify)
        .ok_or("version_unhealthy")?;
    if !version::is_stable(&version) {
        return Err("custom_channel");
    }
    let (release, updates_disabled) = match tool {
        ToolId::Antigravity => (Some((antigravity_url(), ReleaseFormat::Json)), false),
        ToolId::Copilot => (
            Some((latest_url("@github/copilot"), ReleaseFormat::Json)),
            settings::copilot_disabled(context)?,
        ),
        ToolId::OpenCode => (
            Some((latest_url("@opencode/cli"), ReleaseFormat::Json)),
            settings::opencode_disabled(context)?,
        ),
        // `omp update --check` reports its own offer.
        _ => (None, false),
    };
    Ok(Layout {
        source,
        reason: (tool == ToolId::OpenCode && !version.starts_with("2."))
            .then_some("incompatible_version"),
        version,
        channel: "latest".to_owned(),
        root: launcher.to_path_buf(),
        evidence: vec![identity],
        style: UpdateStyle::InPlace,
        release,
        updates_disabled,
    })
}

fn antigravity_url() -> String {
    let system = if cfg!(target_os = "macos") {
        "darwin"
    } else {
        "linux"
    };
    let machine = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "amd64"
    };
    format!(
        "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/{system}_{machine}.json"
    )
}
