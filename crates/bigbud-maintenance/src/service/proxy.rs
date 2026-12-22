//! CLIProxyAPI under Homebrew services or a systemd user unit.

use crate::brew::brew;
use crate::command::{Invocation, read};
use crate::context::Context;
use crate::protocol::InstallationProof;
use bigbud_system::process_usage::ProcessUse;
use std::path::Path;

const UNIT: &str = "cli-proxy-api.service";

/// The command that restarts `process`, when its service manager confirms that it owns it.
pub(super) fn restart_command(
    context: &Context,
    proof: &InstallationProof,
    process: &ProcessUse,
) -> Option<Invocation> {
    if cfg!(target_os = "linux") && systemd_pid(context) == Some(process.pid) {
        return Some(Invocation::new(
            context.find("systemctl")?,
            &["--user", "restart", UNIT],
        ));
    }
    let package = proof.package_id.as_deref()?;
    let info = brew(proof, &["services", "info", package, "--json"])?;
    let output = read(&info, context, context.limits.verify).ok()?;
    let list: serde_json::Value = serde_json::from_slice(&output.stdout).ok()?;
    let service = list.get(0)?;
    let owned = service.get("name")?.as_str()? == package
        && service.get("running")?.as_bool()?
        && service.get("pid")?.as_u64()? == u64::from(process.pid);
    owned
        .then(|| brew(proof, &["services", "restart", package]))
        .flatten()
}

fn systemd_pid(context: &Context) -> Option<u32> {
    let show = Invocation::new(
        context.find("systemctl")?,
        &["--user", "show", UNIT, "--property=MainPID", "--value"],
    );
    let output = read(&show, context, context.limits.identify).ok()?;
    output
        .text()
        .ok()?
        .trim()
        .parse()
        .ok()
        .filter(|pid| *pid > 0)
}

/// The version folder the running program was started from.
pub(super) fn version(proof: &InstallationProof, process: &ProcessUse) -> Option<String> {
    let cellar = Path::new(proof.prefix.as_deref()?)
        .join("Cellar")
        .join(proof.package_id.as_deref()?);
    process
        .executable
        .as_deref()?
        .strip_prefix(cellar)
        .ok()?
        .components()
        .next()?
        .as_os_str()
        .to_str()
        .map(str::to_owned)
}
