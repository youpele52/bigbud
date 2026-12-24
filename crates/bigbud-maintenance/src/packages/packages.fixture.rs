use crate::context::fixture::Sandbox;

pub(crate) fn integrity() -> String {
    format!("sha512-{}==", "A".repeat(86))
}

pub(crate) fn release(package: &str, version: &str) -> String {
    let name = package.rsplit('/').next().expect("name");
    format!(
        r#"{{"name":"{package}","version":"{version}","dist":{{"integrity":"{}",
        "tarball":"https://registry.npmjs.org/{package}/-/{name}-{version}.tgz"}}}}"#,
        integrity()
    )
}

impl Sandbox {
    pub fn package(&self, modules: &str, package: &str, command: &str, version: &str) {
        self.script(
            &format!("{modules}/{package}/bin/cli.js"),
            &format!("echo {version}"),
        );
        self.write(
            &format!("{modules}/{package}/package.json"),
            &format!(
                r#"{{"name":"{package}","version":"{version}","bin":{{"{command}":"bin/cli.js"}}}}"#
            ),
        );
    }

    /// Codex 1.0.0 under a pretend npm, linked at `npm/bin/codex`.
    pub fn npm_codex(&self) {
        let modules = "npm/lib/node_modules";
        self.package(modules, "@openai/codex", "codex", "1.0.0");
        self.script(&format!("{modules}/npm/bin/npm-cli.js"), "exit 1");
        self.write(
            &format!("{modules}/npm/package.json"),
            r#"{"name":"npm","version":"10.0.0"}"#,
        );
        self.write(
            &format!("{modules}/.package-lock.json"),
            &format!(
                r#"{{"lockfileVersion":3,"packages":{{"node_modules/@openai/codex":{{"version":"1.0.0",
                "resolved":"https://registry.npmjs.org/@openai/codex/-/codex-1.0.0.tgz",
                "integrity":"{}"}}}}}}"#,
                integrity()
            ),
        );
        self.script("npm/bin/node", "exec /bin/sh \"$@\"");
        self.link(
            self.root
                .join(format!("{modules}/@openai/codex/bin/cli.js")),
            "npm/bin/codex",
        );
    }
}
