use std::{
    collections::{HashMap, hash_map::Entry},
    time::{Duration, Instant},
};

#[path = "owner_grants.budget.rs"]
pub(crate) mod budget;
#[path = "owner_grants.consumed.rs"]
mod consumed;

use consumed::Consumed;

use budget::{Budget, Class};
use prost::Message;
use sha2::{Digest, Sha256};

use crate::{
    Token, random_token,
    v1::{ErrorCode, Request, request::Operation},
};

const GRANT_TTL: Duration = Duration::from_secs(15);
const MAX_PENDING: usize = 32;

/// The exact target a grant is bound to. A grant never satisfies a request for
/// another target or a stale generation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Binding {
    pub(super) target_id: String,
    pub(super) generation: Vec<u8>,
}

struct Grant {
    request_id: Vec<u8>,
    operands: Token,
    class: Class,
    scope: String,
    expires: Instant,
    binding: Binding,
}

/// The grant-issuance bound is enforced twice: once for the whole owner and
/// once per target. One noisy target can exhaust its own background share
/// without consuming another target's interactive reserve.
#[derive(Default)]
pub(super) struct Grants {
    pending: HashMap<Token, Grant>,
    consumed: Consumed,
    pub(super) budget: Budget,
    target_budgets: HashMap<String, Budget>,
}

/// Owner-scoped operations (alias discovery) share one bucket, so an arbitrary
/// request target id cannot grow the per-target map without bound. The map holds
/// at most `MAX_TARGET_SCOPES` real targets plus the owner bucket.
const OWNER_SCOPE: &str = "";
const MAX_TARGET_SCOPES: usize = 8;

impl Grants {
    pub(super) fn new(budget: Budget) -> Self {
        Self {
            budget,
            pending: HashMap::new(),
            consumed: Consumed::default(),
            target_budgets: HashMap::new(),
        }
    }

    fn release(&mut self, scope: &str, class: Class) {
        self.budget.release(class);
        if let Some(budget) = self.target_budgets.get_mut(scope) {
            budget.release(class);
        }
    }

    /// Resolves the accounting bucket for one target. Real targets are capped by
    /// the target registry; anything beyond the cap shares the owner bucket.
    fn scope_for(&self, target: &str) -> String {
        if target.is_empty() {
            return OWNER_SCOPE.to_owned();
        }
        if self.target_budgets.contains_key(target) || self.target_budgets.len() < MAX_TARGET_SCOPES
        {
            target.to_owned()
        } else {
            OWNER_SCOPE.to_owned()
        }
    }

    pub(super) fn revoke_pending(&mut self) {
        let scopes: Vec<(String, Class)> = self
            .pending
            .values()
            .map(|grant| (grant.scope.clone(), grant.class))
            .collect();
        for (scope, class) in scopes {
            self.release(&scope, class);
        }
        self.pending.clear();
    }

    /// Whether an unexpired grant is still outstanding for `target`.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(super) fn pending_for(&self, target: &str, now: Instant) -> bool {
        self.pending
            .values()
            .any(|grant| grant.binding.target_id == target && grant.expires > now)
    }

    pub(super) fn issue(
        &mut self,
        request: &Request,
        binding: Binding,
        operation: Operation,
        now: Instant,
    ) -> Result<Token, ErrorCode> {
        if !request.grant.is_empty() || self.consumed.contains(&request.request_id, now) {
            return Err(ErrorCode::OperationDenied);
        }
        let kind = consumed::kind_of(&operation);
        let mut expired = Vec::new();
        self.pending.retain(|_, grant| {
            if grant.expires > now {
                true
            } else {
                expired.push((grant.scope.clone(), grant.class));
                false
            }
        });
        for (scope, class) in expired {
            self.release(&scope, class);
        }
        // A full ledger or too many outstanding grants is capacity, not a lost
        // owner: the client waits and retries within its deadline. A consumed id is
        // never evicted to make room (see `owner_grants.consumed.rs`).
        if self.pending.len() >= MAX_PENDING || !self.consumed.has_room(kind, now) {
            return Err(ErrorCode::OwnerCapacity);
        }
        let class = Class::of(&operation);
        // The owner-wide budget is the owner's capacity; the per-target one below is the host's.
        self.budget
            .admit(class)
            .map_err(|_| ErrorCode::OwnerCapacity)?;
        let scope = self.scope_for(&binding.target_id);
        let target_admitted = self
            .target_budgets
            .entry(scope.clone())
            .or_default()
            .admit(class);
        if let Err(error) = target_admitted {
            self.budget.release(class);
            return Err(error);
        }
        let token = match random_token() {
            Ok(token) => token,
            Err(_) => {
                self.release(&scope, class);
                return Err(ErrorCode::OwnerUnavailable);
            }
        };
        let Entry::Vacant(entry) = self.pending.entry(token) else {
            self.release(&scope, class);
            return Err(ErrorCode::OwnerUnavailable);
        };
        entry.insert(Grant {
            request_id: request.request_id.clone(),
            operands: operand_digest(operation),
            class,
            scope,
            expires: now + GRANT_TTL,
            binding,
        });
        Ok(token)
    }

    pub(super) fn consume(
        &mut self,
        request: &Request,
        operation: Operation,
        now: Instant,
    ) -> Result<Binding, ErrorCode> {
        let kind = consumed::kind_of(&operation);
        let token =
            <&Token>::try_from(request.grant.as_slice()).map_err(|_| ErrorCode::OperationDenied)?;
        let Entry::Occupied(entry) = self.pending.entry(*token) else {
            return Err(ErrorCode::OperationDenied);
        };
        let grant = entry.get();
        if grant.expires <= now {
            let class = grant.class;
            let scope = grant.scope.clone();
            entry.remove();
            self.release(&scope, class);
            return Err(ErrorCode::OperationDenied);
        }
        // Target and generation are compared before the request is accepted, so a
        // grant issued for one target can never authorize another.
        if grant.binding.target_id != request.target_id {
            return Err(ErrorCode::TargetMismatch);
        }
        if grant.binding.generation != request.target_generation {
            return Err(ErrorCode::StaleGeneration);
        }
        if grant.request_id != request.request_id
            || grant.operands != operand_digest(operation)
            || self.consumed.contains(&request.request_id, now)
        {
            return Err(ErrorCode::OperationDenied);
        }
        // The grant is spent either way: a capacity refusal releases its budget too.
        let grant = entry.remove();
        self.release(&grant.scope, grant.class);
        if !self.consumed.has_room(kind, now) {
            return Err(ErrorCode::OwnerCapacity);
        }
        self.consumed.insert(&request.request_id, kind, now);
        Ok(grant.binding)
    }

    #[cfg(test)]
    pub(super) fn target_active(&self, target: &str, class: Class) -> usize {
        self.target_budgets
            .get(target)
            .map_or(0, |budget| budget.active(class))
    }
}

fn operand_digest(mut operation: Operation) -> Token {
    if let Operation::ListFolders(operand) = &mut operation
        && operand.path.as_deref() == Some("")
    {
        operand.path = None;
    }
    // Canonical v1 encoding: only the normalized operation from a fresh request.
    let normalized = Request {
        operation: Some(operation),
        ..Request::default()
    };
    let mut digest = Sha256::new();
    digest.update(b"bigbud.ssh_owner.v1/operands\0");
    digest.update(normalized.encode_to_vec());
    digest.finalize().into()
}

#[cfg(test)]
#[path = "owner_grants.tests.rs"]
mod tests;
