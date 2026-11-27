//! U27 step 4 / U32 on a gated production target: an applicable `Match exec`
//! runs only once approved, and an unsupported routing or trust directive with
//! no approval form is `directiveRefused`, named once for the inspection.

use super::super::proxy_gate::Expansion;
use super::super::syntax::{ExecPredicate, Tokens, match_stanza};
use super::super::{Directive, ErrorCode, UNSUPPORTED};
use super::Evaluation;

impl Evaluation<'_> {
    pub(super) fn match_active(&self, args: &mut Tokens<'_>) -> Result<bool, ErrorCode> {
        let route = self.settings.route(self.alias, self.facts);
        let gate = self.facts.proxy_gate();
        let exec = |command: &str| {
            let expansion = Expansion {
                host: route.host,
                port: route.port,
                user: route.user,
                alias: self.alias,
                local_user: self.facts.local_user(),
            };
            gate.ok_or(UNSUPPORTED)?.match_exec(command, &expansion)
        };
        let exec: Option<ExecPredicate<'_>> = gate.map(|_| &exec as _);
        match_stanza(
            args,
            route.host,
            self.alias,
            route.user,
            self.facts.local_user(),
            exec,
        )
    }

    pub(super) fn refuse(&self, directive: Directive, code: ErrorCode) -> ErrorCode {
        match self.facts.proxy_gate() {
            Some(gate) if code == UNSUPPORTED => gate.refuse(directive).unwrap_or(code),
            _ => code,
        }
    }
}
