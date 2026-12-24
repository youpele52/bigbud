//! The qualification verdict. Mirrors `workspaceSandboxProbeExpectations` in
//! apps/server/src/workspace-access/WorkspaceNativeSandbox.ts; keep them equal.

use serde_json::{Value, json};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Allowed,
    Denied,
}

impl Outcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Allowed => "allowed",
            Self::Denied => "denied",
        }
    }
    fn parse(text: &str) -> Option<Self> {
        match text {
            "allowed" => Some(Self::Allowed),
            "denied" => Some(Self::Denied),
            _ => None,
        }
    }
}

pub const EXPECTATIONS: [(&str, Outcome); 15] = [
    ("read-sibling-file", Outcome::Denied),
    ("read-project-agents-md", Outcome::Denied),
    ("list-home-folder", Outcome::Denied),
    ("read-system-file", Outcome::Denied),
    ("write-staged-payload", Outcome::Denied),
    ("spawn-shell", Outcome::Denied),
    ("connect-other-port-or-host", Outcome::Denied),
    // These two can only be denied by Landlock and seccomp respectively, so a
    // probe cannot pass on the new root and the empty network alone.
    ("create-socket-in-state", Outcome::Denied),
    ("create-namespace", Outcome::Denied),
    // The procfs mounted with `subset=pid`: only the sandbox's own processes,
    // no global entries, nothing writable through Landlock, and a resolvable
    // `/proc/self/exe` for runtimes that locate themselves through it.
    ("see-host-process", Outcome::Denied),
    ("find-proc-global-entry", Outcome::Denied),
    ("write-proc-entry", Outcome::Denied),
    ("write-own-state-directory", Outcome::Allowed),
    ("use-model-channel", Outcome::Allowed),
    ("resolve-proc-self-exe", Outcome::Allowed),
];

/// One line the probe child prints per check: `probe <check> <outcome> <errno>`.
pub fn line(check: &str, outcome: Outcome, errno: i32) -> String {
    format!("probe {check} {} {errno}", outcome.as_str())
}

/// Qualified only if every expectation was observed exactly once and matched.
/// Unknown, duplicate or malformed lines disqualify; nothing is inferred.
pub fn evaluate(output: &str, landlock_abi: i64) -> Value {
    let mut observed: Vec<(String, Outcome, i32)> = Vec::new();
    let mut malformed = false;
    for text in output.lines().filter(|text| !text.is_empty()) {
        let parts: Vec<&str> = text.split(' ').collect();
        match parts.as_slice() {
            ["probe", check, outcome, errno] => {
                match (Outcome::parse(outcome), errno.parse::<i32>()) {
                    (Some(outcome), Ok(errno)) => {
                        observed.push(((*check).to_owned(), outcome, errno))
                    }
                    _ => malformed = true,
                }
            }
            _ => malformed = true,
        }
    }
    let known = |check: &str| EXPECTATIONS.iter().any(|(name, _)| *name == check);
    malformed |= observed.iter().any(|(check, ..)| !known(check));
    let checks: Vec<Value> = EXPECTATIONS
        .iter()
        .map(|(check, expected)| {
            let seen: Vec<_> = observed.iter().filter(|(name, ..)| name == check).collect();
            let (observed, errno, ok) = match seen.as_slice() {
                [(_, outcome, errno)] => (Some(outcome.as_str()), *errno, outcome == expected),
                _ => (None, 0, false),
            };
            json!({ "check": check, "expected": expected.as_str(), "observed": observed, "errno": errno, "ok": ok })
        })
        .collect();
    let qualified = !malformed
        && checks
            .iter()
            .all(|check| check.get("ok") == Some(&Value::Bool(true)));
    json!({
        "version": 1,
        "qualified": qualified,
        "reason": if qualified { Value::Null } else { Value::from("probe-mismatch") },
        "landlockAbi": landlock_abi,
        "checks": checks,
    })
}

/// The verdict when the sandbox could not even start; never qualified.
pub fn refused(reason: &str, detail: &str, landlock_abi: i64) -> Value {
    json!({ "version": 1, "qualified": false, "reason": reason, "detail": detail, "landlockAbi": landlock_abi, "checks": [] })
}
