use super::*;
use crate::v1::{OwnerShutdown, OwnerShutdownReport};

#[test]
fn owner_shutdown_needs_no_storage_revokes_grants_and_ends_the_session() {
    // A disconnected target still drains: shutdown takes no storage admission.
    let (mut session, mut wire, accepted) = start(true);
    let list = request(
        &accepted,
        1,
        Operation::ListFolders(ListFolders { path: None }),
    );
    let pending = grant(&mut session, &mut wire, list);
    let shutdown = grant(
        &mut session,
        &mut wire,
        request(&accepted, 2, Operation::OwnerShutdown(OwnerShutdown {})),
    );
    assert!(!session.shutdown_requested);
    assert_eq!(
        invoke(&mut session, &mut wire, shutdown),
        Outcome::OwnerShutdown(OwnerShutdownReport {
            masters_closed: 0,
            leases_closed: 0,
            attach_cleared: true,
        })
    );
    assert!(session.shutdown_requested);
    // Grants issued before the shutdown are revoked, never executed.
    assert!(matches!(
        invoke(&mut session, &mut wire, pending),
        Outcome::Error(_)
    ));
    assert_eq!(session.transport.probes.get(), 0);
}
