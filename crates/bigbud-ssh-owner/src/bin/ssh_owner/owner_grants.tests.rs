use super::*;
use crate::v1::{Empty, ListFolders};

fn list(path: Option<&str>) -> Operation {
    Operation::ListFolders(ListFolders {
        path: path.map(str::to_owned),
    })
}

fn binding(target: &str, generation: &[u8]) -> Binding {
    Binding {
        target_id: target.into(),
        generation: generation.to_vec(),
    }
}

#[test]
fn grants_bind_request_and_operand_and_are_single_use() {
    let now = Instant::now();
    let mut grants = Grants::default();
    let mut req = Request {
        request_id: vec![1],
        target_id: "target-a".into(),
        ..Request::default()
    };
    req.grant = grants
        .issue(&req, binding("target-a", &[]), list(None), now)
        .unwrap()
        .to_vec();
    assert_eq!(
        grants.consume(&req, list(Some("other")), now),
        Err(ErrorCode::OperationDenied)
    );
    assert_eq!(
        grants.consume(&req, Operation::Connect(Empty {}), now),
        Err(ErrorCode::OperationDenied)
    );
    req.request_id = vec![2];
    assert_eq!(
        grants.consume(&req, list(None), now),
        Err(ErrorCode::OperationDenied)
    );
    req.request_id = vec![1];
    assert_eq!(
        grants.consume(&req, list(Some("")), now),
        Ok(binding("target-a", &[]))
    );
    assert_eq!(
        grants.consume(&req, list(None), now),
        Err(ErrorCode::OperationDenied)
    );
    req.grant.clear();
    grants.revoke_pending();
    assert_eq!(
        grants.issue(&req, binding("target-a", &[]), list(None), now),
        Err(ErrorCode::OperationDenied)
    );
}

#[test]
fn grants_bind_the_exact_target_and_generation() {
    let now = Instant::now();
    let mut grants = Grants::default();
    let mut req = Request {
        request_id: vec![1],
        target_id: "target-a".into(),
        ..Request::default()
    };
    let generation = [9u8; 32];
    req.grant = grants
        .issue(&req, binding("target-a", &generation), list(None), now)
        .unwrap()
        .to_vec();
    // The same request id and operands under another target is refused typed.
    let other = Request {
        target_id: "target-b".into(),
        ..req.clone()
    };
    assert_eq!(
        grants.consume(&other, list(None), now),
        Err(ErrorCode::TargetMismatch)
    );
    let stale = Request {
        target_generation: vec![7; 32],
        ..req.clone()
    };
    assert_eq!(
        grants.consume(&stale, list(None), now),
        Err(ErrorCode::StaleGeneration)
    );
    req.target_generation = generation.to_vec();
    assert_eq!(
        grants.consume(&req, list(None), now),
        Ok(binding("target-a", &generation))
    );
}

#[test]
fn expiration_is_exclusive_and_revocation_removes_pending_grants() {
    let now = Instant::now();
    let mut grants = Grants::default();
    let mut req = Request {
        request_id: vec![1],
        target_id: "target-a".into(),
        ..Request::default()
    };
    req.grant = grants
        .issue(&req, binding("target-a", &[]), list(None), now)
        .unwrap()
        .to_vec();
    assert_eq!(
        grants.consume(&req, list(None), now + GRANT_TTL),
        Err(ErrorCode::OperationDenied)
    );
    req.grant.clear();
    req.grant = grants
        .issue(&req, binding("target-a", &[]), list(None), now)
        .unwrap()
        .to_vec();
    grants.revoke_pending();
    assert_eq!(
        grants.consume(&req, list(None), now),
        Err(ErrorCode::OperationDenied)
    );
}

/// Found live (Phase 7 review): 16 panes polling their output reached the old 4096-id
/// cap in seconds, after which the owner refused every request as `owner_unavailable`
/// and every pane's close failed as a lost host.
fn dispatch(
    grants: &mut Grants,
    id: u32,
    operation: &Operation,
    now: Instant,
) -> Result<(), ErrorCode> {
    let mut req = Request {
        request_id: id.to_be_bytes().to_vec(),
        target_id: "target-a".into(),
        ..Request::default()
    };
    req.grant = grants
        .issue(&req, binding("target-a", &[]), operation.clone(), now)?
        .to_vec();
    grants.consume(&req, operation.clone(), now).map(drop)
}

#[test]
fn polling_reads_never_exhaust_the_dispatched_id_ledger() {
    let now = Instant::now();
    let mut grants = Grants::default();
    let status = Operation::TerminalStatus(crate::v1::ProofTerminalLease::default());
    for id in 0..20_000 {
        assert_eq!(
            dispatch(&mut grants, id, &status, now),
            Ok(()),
            "request {id}"
        );
    }
    assert_eq!(grants.consumed.len(), 0);
}

#[test]
fn other_ids_are_kept_for_the_retention_and_a_full_ledger_is_capacity_not_a_lost_owner() {
    let now = Instant::now();
    let mut grants = Grants::default();
    let connect = Operation::Connect(Empty {});
    for id in 0..u32::try_from(consumed::CAPACITY).unwrap() {
        assert_eq!(dispatch(&mut grants, id, &connect, now), Ok(()));
    }
    let next = u32::try_from(consumed::CAPACITY).unwrap();
    assert_eq!(
        dispatch(&mut grants, next, &connect, now),
        Err(ErrorCode::OwnerCapacity)
    );
    // A dispatched id is refused a new grant while it is retained...
    assert_eq!(
        dispatch(&mut grants, 7, &connect, now + consumed::RETENTION / 2),
        Err(ErrorCode::OperationDenied)
    );
    // ...and the ledger makes room only by dropping ids past their retention.
    let later = now + consumed::RETENTION;
    assert_eq!(dispatch(&mut grants, next, &connect, later), Ok(()));
    assert_eq!(grants.consumed.len(), 1);
}

fn request(id: u32) -> Request {
    Request {
        request_id: id.to_be_bytes().to_vec(),
        target_id: "target-a".into(),
        ..Request::default()
    }
}

fn input() -> Operation {
    Operation::TerminalInput(crate::v1::ProofTerminalInput::default())
}

/// Security review F1–F3, F6: a full ledger refuses only new recorded work.
#[test]
fn a_full_ledger_still_serves_fenced_verbs_and_teardown_and_frees_refused_grants() {
    let now = Instant::now();
    let mut grants = Grants::default();
    let connect = Operation::Connect(Empty {});
    let capacity = u32::try_from(consumed::CAPACITY).unwrap();
    // A grant issued while there was room, consumed only after the ledger filled.
    let mut late = request(capacity + 100);
    late.grant = grants
        .issue(&late, binding("target-a", &[]), connect.clone(), now)
        .unwrap()
        .to_vec();
    for id in 0..capacity {
        assert_eq!(dispatch(&mut grants, id, &connect, now), Ok(()));
    }
    assert!(grants.consumed.is_high(), "the ledger reports passing 80 %");
    // F3: the refused grant is spent and its budget released, not left pending.
    assert_eq!(
        grants.consume(&late, connect.clone(), now),
        Err(ErrorCode::OwnerCapacity)
    );
    assert_eq!(grants.target_active("target-a", Class::Interactive), 0);
    assert_eq!(
        grants.consume(&late, connect.clone(), now),
        Err(ErrorCode::OperationDenied)
    );
    // F1: terminals keep working while the ledger is full.
    let status = Operation::TerminalStatus(crate::v1::ProofTerminalLease::default());
    assert_eq!(dispatch(&mut grants, capacity + 1, &status, now), Ok(()));
    assert_eq!(dispatch(&mut grants, capacity + 2, &input(), now), Ok(()));
    assert_eq!(
        dispatch(&mut grants, capacity + 3, &connect, now),
        Err(ErrorCode::OwnerCapacity)
    );
    // F2: teardown has a reserve past the capacity, and is still recorded.
    let close = Operation::CloseTerminal(crate::v1::ProofTerminalLease::default());
    let shutdown = Operation::OwnerShutdown(Default::default());
    assert_eq!(dispatch(&mut grants, capacity + 4, &close, now), Ok(()));
    assert_eq!(dispatch(&mut grants, capacity + 5, &shutdown, now), Ok(()));
    assert_eq!(grants.consumed.len(), consumed::CAPACITY + 2);
    assert_eq!(
        dispatch(&mut grants, capacity + 4, &close, now),
        Err(ErrorCode::OperationDenied)
    );
    // Past the retention the ledger empties and the report re-arms.
    assert_eq!(
        dispatch(
            &mut grants,
            capacity + 6,
            &connect,
            now + consumed::RETENTION
        ),
        Ok(())
    );
    assert!(!grants.consumed.is_high());
}

/// Security review F4 and F7: a fenced verb's grant is single use, and its id is
/// refused a new grant for `RECENT`.
#[test]
fn fenced_verbs_keep_single_use_grants_and_a_recent_duplicate_window() {
    let now = Instant::now();
    let mut grants = Grants::default();
    let status = Operation::TerminalStatus(crate::v1::ProofTerminalLease::default());
    for (id, operation) in [(1, input()), (2, status)] {
        let mut req = request(id);
        req.grant = grants
            .issue(&req, binding("target-a", &[]), operation.clone(), now)
            .unwrap()
            .to_vec();
        assert!(grants.consume(&req, operation.clone(), now).is_ok());
        assert_eq!(
            grants.consume(&req, operation.clone(), now),
            Err(ErrorCode::OperationDenied)
        );
        // The same id cannot get a new grant (for any verb) within the window.
        req.grant.clear();
        assert_eq!(
            grants.issue(
                &req,
                binding("target-a", &[]),
                Operation::Connect(Empty {}),
                now
            ),
            Err(ErrorCode::OperationDenied)
        );
    }
    assert_eq!(grants.consumed.len(), 0);
    assert_eq!(grants.consumed.recent_len(), 2);
    let after = now + consumed::RECENT;
    assert_eq!(dispatch(&mut grants, 1, &input(), after), Ok(()));
    assert_eq!(grants.consumed.recent_len(), 1);
}
