use crate::command::Invocation;
use crate::context::Context;
use crate::protocol::{InstallationProof, InstallerKind};
use std::path::Path;

/// An exact-version install by the manager that already owns the package.
pub(crate) fn install(
    context: &Context,
    proof: &InstallationProof,
    version: &str,
) -> Option<Invocation> {
    let manager = proof.manager_path.as_deref()?;
    let prefix = proof.prefix.as_deref()?;
    let package = format!("{}@{version}", proof.package_id.as_deref()?);
    let home = Path::new(prefix).parent().and_then(Path::parent);
    match proof.installer {
        InstallerKind::GlobalNpm => {
            let node = Path::new(prefix).join("bin/node");
            let node = if node.is_file() {
                node
            } else {
                context.find("node")?
            };
            Some(
                Invocation::new(
                    node,
                    &[manager, "install", "--global", "--prefix", prefix, &package],
                )
                .env(&[
                    ("NPM_CONFIG_UPDATE_NOTIFIER", "false"),
                    ("NPM_CONFIG_FUND", "false"),
                    ("NPM_CONFIG_AUDIT", "false"),
                ]),
            )
        }
        InstallerKind::GlobalPnpm => {
            // pnpm refuses global installs unless its home is set and on PATH.
            let home = home?.to_str()?;
            let path = format!("{home}/bin:{home}:{}", context.env.get("PATH")?);
            Some(
                Invocation::new(manager, &["add", "--global", &package])
                    .env(&[("PNPM_HOME", home), ("PATH", &path)]),
            )
        }
        InstallerKind::GlobalBun => Some(
            Invocation::new(manager, &["add", "--global", &package])
                .env(&[("BUN_INSTALL", home?.to_str()?)]),
        ),
        InstallerKind::GlobalYarn => Some(Invocation::new(
            manager,
            &[
                "global",
                "add",
                &package,
                "--non-interactive",
                "--global-folder",
                prefix,
            ],
        )),
        _ => None,
    }
}
