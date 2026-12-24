use crate::command::{Invocation, read};
use crate::context::Context;
use crate::evidence::digest;
use crate::packages::latest;
use crate::protocol::{Candidate, InstallationProof, ToolId};
use crate::version;
use serde_json::Value;

/// The version this maker's updater would install now, if it is newer.
pub(crate) fn offer(
    context: &Context,
    proof: &InstallationProof,
    metadata: Option<&str>,
) -> Result<Option<Candidate>, &'static str> {
    let installed = proof
        .observed_version
        .as_deref()
        .ok_or("version_unhealthy")?;
    let (version, checksum) = if proof.tool == ToolId::OhMyPi {
        match oh_my_pi(context, proof, installed)? {
            Some(version) => (version, None),
            None => return Ok(None),
        }
    } else {
        published(proof, metadata.ok_or("release_missing")?)?
    };
    if !version::compare(&version, installed)
        .ok_or("release_malformed")?
        .is_gt()
    {
        return Ok(None);
    }
    if proof.tool == ToolId::OpenCode && !version.starts_with("2.") {
        return Err("incompatible_version");
    }
    let source = proof.source.clone().ok_or("identity_changed")?;
    Ok(Some(Candidate {
        digest: checksum.unwrap_or_else(|| digest(format!("{source}\n{version}").as_bytes())),
        version,
        source,
        channel: proof.channel.clone().ok_or("identity_changed")?,
        compatible: true,
        pinned: false,
        exact_package_id: proof.package_id.clone(),
    }))
}

fn published(
    proof: &InstallationProof,
    metadata: &str,
) -> Result<(String, Option<String>), &'static str> {
    let checksum = |(version, checksum)| (version, Some(checksum));
    match proof.tool {
        ToolId::ClaudeCode => {
            let version = metadata.trim();
            version::is_stable(version)
                .then(|| (version.to_owned(), None))
                .ok_or("release_malformed")
        }
        ToolId::Pi => latest("@earendil-works/pi-coding-agent", metadata).map(checksum),
        ToolId::OpenCode => latest("@opencode/cli", metadata).map(checksum),
        ToolId::Copilot => latest("@github/copilot", metadata).map(checksum),
        ToolId::Devin => {
            let item = parse(metadata)?;
            let sum = item
                .pointer(&format!("/platforms/{}/sha256", devin_platform()))
                .and_then(Value::as_str)
                .filter(|sum| is_hex(sum, 64))
                .ok_or("release_unverified")?;
            Ok((version_of(&item)?, Some(sum.to_owned())))
        }
        ToolId::Antigravity => {
            let item = parse(metadata)?;
            let sum = item
                .get("sha512")
                .and_then(Value::as_str)
                .filter(|sum| is_hex(sum, 128))
                .ok_or("release_unverified")?;
            Ok((version_of(&item)?, Some(sum.to_owned())))
        }
        ToolId::MuseCode => {
            let item = parse(metadata)?;
            let text = |key: &str| item.get(key).and_then(Value::as_str);
            if text("channel") != proof.channel.as_deref() || text("state") != Some("public") {
                return Err("release_unverified");
            }
            Ok((version_of(&item)?, None))
        }
        _ => Err("no_version_source"),
    }
}

fn parse(metadata: &str) -> Result<Value, &'static str> {
    serde_json::from_str(metadata).map_err(|_| "release_malformed")
}

fn version_of(item: &Value) -> Result<String, &'static str> {
    item.get("version")
        .and_then(Value::as_str)
        .filter(|version| version::is_stable(version))
        .map(str::to_owned)
        .ok_or("release_malformed")
}

fn is_hex(value: &str, length: usize) -> bool {
    value.len() == length && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn devin_platform() -> &'static str {
    match (cfg!(target_os = "macos"), cfg!(target_arch = "aarch64")) {
        (true, true) => "aarch64-apple-darwin",
        (true, false) => "x86_64-apple-darwin",
        (false, true) => "aarch64-unknown-linux",
        (false, false) => "x86_64-unknown-linux",
    }
}

fn oh_my_pi(
    context: &Context,
    proof: &InstallationProof,
    installed: &str,
) -> Result<Option<String>, &'static str> {
    let check =
        Invocation::new(&proof.launcher_path, &["update", "--check"]).env(&[("NO_COLOR", "1")]);
    let output = read(&check, context, context.limits.offer).map_err(|error| error.code())?;
    if !output.status.success() {
        return Err("release_unverified");
    }
    read_check(output.text().map_err(|error| error.code())?, installed)
}

/// oh-my-pi names a pinned version, another channel or an outside manager in this output.
fn read_check(output: &str, installed: &str) -> Result<Option<String>, &'static str> {
    let output = crate::operation::plain(output);
    let lower = output.to_ascii_lowercase();
    if lower.contains("pinned") {
        return Err("pinned");
    }
    if lower.contains("channel:") {
        return Err("custom_channel");
    }
    if lower.contains("managed by") || lower.contains("kept up to date by") {
        return Err("manual_installer");
    }
    let field = |name: &str| {
        output
            .lines()
            .find_map(|line| line.trim().strip_prefix(name))
            .map(str::trim)
    };
    if field("Current version: ") != Some(installed) {
        return Err("release_unverified");
    }
    match field("New version available: ") {
        Some(version)
            if version::compare(version, installed).is_some_and(|order| order.is_gt()) =>
        {
            Ok(Some(version.to_owned()))
        }
        None if output
            .lines()
            .any(|line| line.trim_end().ends_with("Already up to date")) =>
        {
            Ok(None)
        }
        _ => Err("release_unverified"),
    }
}

#[cfg(test)]
mod tests {
    use super::read_check;

    #[test]
    fn reads_only_a_plain_stable_oh_my_pi_offer() {
        let available = "Current version: 1.4.0\nNew version available: 1.5.0\n";
        assert_eq!(read_check(available, "1.4.0"), Ok(Some("1.5.0".to_owned())));
        assert_eq!(
            read_check("Current version: 1.4.0\n✔ Already up to date", "1.4.0"),
            Ok(None)
        );
        for (extra, reason) in [
            ("Channel: beta", "custom_channel"),
            ("Version is pinned", "pinned"),
            ("Managed by Homebrew", "manual_installer"),
            ("Kept up to date by bun", "manual_installer"),
        ] {
            assert_eq!(
                read_check(&format!("{available}{extra}"), "1.4.0"),
                Err(reason)
            );
        }
        assert_eq!(read_check(available, "1.3.0"), Err("release_unverified"));
        assert_eq!(
            read_check(&available.replace("1.5.0", "1.4.0"), "1.4.0"),
            Err("release_unverified")
        );
    }
}
