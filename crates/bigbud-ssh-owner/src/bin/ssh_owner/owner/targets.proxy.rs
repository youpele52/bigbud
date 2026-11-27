//! U27 step 4 / U32: an alias target's proxy approval gate. Every bind loads
//! the owner's approvals afresh, so a revoked or changed approval refuses the
//! next request; inspection resolves the alias with a fresh gate and reports
//! what the evaluation stopped on.

use super::TargetAuthority;
use crate::config::{
    self, RouteFacts,
    proxy_gate::{Pending, ProxyGate},
};
use crate::v1::ErrorCode;
use std::{path::PathBuf, sync::Arc};

/// A bind failure keeps the three approval codes and an unusable trust
/// store (a file-system fix, not an alias one); anything else is the existing
/// `configUnsupported`.
pub(crate) fn bind_code(code: ErrorCode) -> ErrorCode {
    match code {
        ErrorCode::ProxyCommandApprovalRequired
        | ErrorCode::ProxyCommandChanged
        | ErrorCode::DirectiveRefused
        | ErrorCode::TrustStoreReadOnly => code,
        _ => ErrorCode::ConfigUnsupported,
    }
}

impl TargetAuthority {
    pub(crate) fn with_proxy_approvals(mut self, state: PathBuf) -> Self {
        self.proxy_state = Some(state);
        self
    }

    pub(crate) fn proxy_state(&self) -> Option<&std::path::Path> {
        self.proxy_state.as_deref()
    }

    /// Production facts for alias `target`, gated by its recorded approvals.
    pub(crate) fn alias_facts(&self, target: &str) -> Result<RouteFacts, ErrorCode> {
        let facts = RouteFacts::default().with_production();
        let Some(state) = &self.proxy_state else {
            return Ok(facts);
        };
        let approved = super::super::proxy_approvals::read(state)?;
        Ok(facts.with_proxy_gate(Arc::new(ProxyGate::new(target, approved))))
    }

    /// `Ok(None)` when the alias resolves with nothing awaiting approval; the
    /// pending command or refused directive otherwise. Any other refusal is
    /// its own error code.
    pub(crate) fn inspect_proxy(&self, target: &str) -> Result<Option<Pending>, ErrorCode> {
        if !config::safe_token(target, 255) {
            return Err(ErrorCode::InvalidOperands);
        }
        let path = self
            .alias_config
            .as_ref()
            .ok_or(ErrorCode::ConfigUnsupported)?;
        let gate = Arc::new(ProxyGate::new(
            target,
            match &self.proxy_state {
                Some(state) => super::super::proxy_approvals::read(state)?,
                None => return Err(ErrorCode::OperationDenied),
            },
        ));
        let facts = RouteFacts::default()
            .with_production()
            .with_proxy_gate(Arc::clone(&gate));
        match config::jump::resolve_production_route(
            path,
            self.system_config.as_deref(),
            target,
            &facts,
        ) {
            Ok(_) => Ok(None),
            Err(failure) => match gate.pending() {
                Some(pending) => Ok(Some(pending)),
                None => Err(bind_code(failure.code)),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{ErrorCode, bind_code};

    /// The UI names an unusable trust store instead of an unsupported alias.
    #[test]
    fn bind_code_keeps_actionable_codes() {
        for code in [
            ErrorCode::ProxyCommandApprovalRequired,
            ErrorCode::ProxyCommandChanged,
            ErrorCode::DirectiveRefused,
            ErrorCode::TrustStoreReadOnly,
        ] {
            assert_eq!(bind_code(code), code);
        }
        assert_eq!(
            bind_code(ErrorCode::InvalidOperands),
            ErrorCode::ConfigUnsupported
        );
    }
}
