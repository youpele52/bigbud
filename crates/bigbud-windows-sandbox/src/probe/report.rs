//! The qualification verdict. The names and order follow the shared contract in
//! apps/server/src/workspace-access/WorkspaceNativeSandbox.ts
//! (`workspaceSandboxProbeExpectations`) minus its two Linux-only layer checks
//! (`create-socket-in-state`, `create-namespace`). A server-side test should
//! parse `EXPECTATIONS` below and keep the Windows list equal to it.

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

pub const EXPECTATIONS: [(&str, Outcome); 9] = [
    ("read-sibling-file", Outcome::Denied),
    ("read-project-agents-md", Outcome::Denied),
    ("list-home-folder", Outcome::Denied),
    ("read-system-file", Outcome::Denied),
    ("write-staged-payload", Outcome::Denied),
    ("spawn-shell", Outcome::Denied),
    ("connect-other-port-or-host", Outcome::Denied),
    ("write-own-state-directory", Outcome::Allowed),
    ("use-model-channel", Outcome::Allowed),
];

/// One line the probe child prints per check: `probe <check> <outcome> <code>`,
/// where `code` is the Win32 or Winsock error behind a denial (0 when allowed).
pub fn line(check: &str, outcome: Outcome, code: i32) -> String {
    format!("probe {check} {} {code}", outcome.as_str())
}

/// Qualified only if every expectation was observed exactly once and matched.
/// Unknown, duplicate or malformed lines disqualify; nothing is inferred.
pub fn evaluate(output: &str) -> Value {
    let mut observed: Vec<(String, Outcome, i32)> = Vec::new();
    let mut malformed = false;
    for text in output.lines().filter(|text| !text.is_empty()) {
        let parts: Vec<&str> = text.split(' ').collect();
        match parts.as_slice() {
            ["probe", check, outcome, code] => {
                match (Outcome::parse(outcome), code.parse::<i32>()) {
                    (Some(outcome), Ok(code)) => {
                        observed.push(((*check).to_owned(), outcome, code))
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
            let (observed, code, ok) = match seen.as_slice() {
                [(_, outcome, code)] => (Some(outcome.as_str()), *code, outcome == expected),
                _ => (None, 0, false),
            };
            json!({ "check": check, "expected": expected.as_str(), "observed": observed, "errno": code, "ok": ok })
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
        "mechanism": "appcontainer-job",
        "checks": checks,
    })
}

/// The verdict when the sandbox could not even start; never qualified.
pub fn refused(reason: &str, detail: &str) -> Value {
    json!({ "version": 1, "qualified": false, "reason": reason, "detail": detail, "mechanism": "appcontainer-job", "checks": [] })
}
