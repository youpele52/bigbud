//! A changed descriptor for a resolved target: an idle target is rebuilt for it
//! under the same generation; a busy one, or a pinned one, stays refused.

use crate::{
    owner::{Owner, terminal::production_tests::support::Fixture},
    v1::{ErrorCode, ListFolders, Request, TargetDescriptor, request::Operation},
};

const TARGET: &str = "ssh:host=a";

fn request(owner: &Owner, id: u8, descriptor: TargetDescriptor, generation: &[u8]) -> Request {
    Request {
        request_id: vec![id],
        owner_epoch: owner.epoch.to_vec(),
        target_id: TARGET.into(),
        target_generation: generation.to_vec(),
        target_descriptor: Some(TargetDescriptor {
            generation: generation.to_vec(),
            ..descriptor
        }),
        operation: Some(Operation::ListFolders(ListFolders::default())),
        ..Request::default()
    }
}

/// `TARGET`'s descriptor dialling `host`.
fn at(fixture: &Fixture, host: &str) -> TargetDescriptor {
    TargetDescriptor {
        host: host.into(),
        ..fixture.descriptor(TARGET, 22222)
    }
}

/// An owner that resolved `TARGET` at 127.0.0.1 for a grant, with no grant left.
fn resolved(fixture: &Fixture) -> Owner {
    let mut owner = fixture.owner(None);
    let first = request(&owner, 9, at(fixture, "127.0.0.1"), &[]);
    assert_eq!(owner.issue(first).error, ErrorCode::Unspecified as i32);
    owner.grants.revoke_pending();
    owner
}

fn host(owner: &mut Owner) -> String {
    let slot = owner.targets.take(TARGET).unwrap();
    let host = slot.transport.as_ref().unwrap().host().to_owned();
    owner.targets.restore(slot);
    host
}

#[test]
fn an_idle_target_is_rebuilt_for_a_changed_descriptor_under_its_generation() {
    let fixture = Fixture::new();
    let mut owner = resolved(&fixture);
    let generation = owner.targets.generation(TARGET).unwrap();
    for named in [generation.to_vec(), Vec::new()] {
        let next = if host(&mut owner) == "127.0.0.1" {
            "127.0.0.2"
        } else {
            "127.0.0.1"
        };
        let changed = request(&owner, 1, at(&fixture, next), &named);
        let issued = owner.issue(changed);
        assert_eq!(issued.error, ErrorCode::Unspecified as i32);
        // The new descriptor is now the target's; its generation is unchanged, so
        // the server's own generation stays current.
        assert_eq!(host(&mut owner), next);
        assert_eq!(owner.targets.generation(TARGET), Some(generation));
        owner.grants.revoke_pending();
    }
}

#[test]
fn the_same_descriptor_resolves_the_same_slot() {
    let fixture = Fixture::new();
    let mut owner = resolved(&fixture);
    let generation = owner.targets.generation(TARGET).unwrap();
    let same = request(&owner, 1, at(&fixture, "127.0.0.1"), &generation);
    assert!(
        owner
            .targets
            .resolve(owner.authority.as_ref(), &same, None)
            .is_ok()
    );
    // Nothing to rebuild: the digest did not change.
    assert_eq!(
        owner
            .targets
            .rebuild_idle(owner.authority.as_ref(), &same)
            .err(),
        Some(ErrorCode::TargetMismatch)
    );
    assert_eq!(host(&mut owner), "127.0.0.1");
    assert_eq!(owner.targets.generation(TARGET), Some(generation));
}

#[test]
fn a_busy_target_keeps_refusing_a_changed_descriptor() {
    let fixture = Fixture::new();
    let mut owner = resolved(&fixture);
    let generation = owner.targets.generation(TARGET).unwrap();
    // An outstanding grant for the target holds it.
    let held = request(&owner, 1, at(&fixture, "127.0.0.1"), &generation);
    assert_eq!(owner.issue(held).error, ErrorCode::Unspecified as i32);
    let changed = |owner: &Owner, id| request(owner, id, at(&fixture, "127.0.0.2"), &[]);
    assert_eq!(
        owner.issue(changed(&owner, 2)).error,
        ErrorCode::TargetMismatch as i32
    );
    owner.grants.revoke_pending();
    // So does an unsettled lane outcome, with no grant outstanding.
    for fence in [
        |slot: &mut super::Slot| slot.lanes.agent_close_uncertain = true,
        |slot: &mut super::Slot| slot.lanes.terminal_uncertain = true,
    ] {
        let mut slot = owner.targets.take(TARGET).unwrap();
        fence(&mut slot);
        owner.targets.restore(slot);
        assert_eq!(
            owner.issue(changed(&owner, 3)).error,
            ErrorCode::TargetMismatch as i32
        );
        assert_eq!(host(&mut owner), "127.0.0.1");
        let mut slot = owner.targets.take(TARGET).unwrap();
        slot.lanes.agent_close_uncertain = false;
        slot.lanes.terminal_uncertain = false;
        owner.targets.restore(slot);
    }
    assert_eq!(owner.targets.generation(TARGET), Some(generation));
}
