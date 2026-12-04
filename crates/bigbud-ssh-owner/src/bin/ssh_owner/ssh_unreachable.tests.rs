use super::*;

#[test]
fn openssh_connect_failures_name_their_cause() {
    for (stderr, code) in [
        (
            "ssh: connect to host 10.0.0.5 port 22: Operation timed out",
            ErrorCode::TargetUnreachableTimedOut,
        ),
        (
            "ssh: connect to host box.internal port 2222: Connection timed out\r\n",
            ErrorCode::TargetUnreachableTimedOut,
        ),
        (
            "ssh: connect to host 127.0.0.1 port 9: Connection refused",
            ErrorCode::TargetUnreachableRefused,
        ),
        (
            "ssh: connect to host fe80::1%en0 port 22: No route to host",
            ErrorCode::TargetUnreachableNoRoute,
        ),
        (
            "ssh: connect to host 2001:db8::1 port 22: Network is unreachable",
            ErrorCode::TargetUnreachableNoRoute,
        ),
        (
            "ssh: connect to host 10.0.0.9 port 22: Host is down",
            ErrorCode::TargetUnreachableNoRoute,
        ),
        (
            "ssh: Could not resolve hostname vpn-only.corp: nodename nor servname provided, or not known",
            ErrorCode::TargetHostUnresolved,
        ),
        (
            "debug line\nssh: connect to host 10.0.0.5 port 22: Operation timed out\n",
            ErrorCode::TargetUnreachableTimedOut,
        ),
    ] {
        assert_eq!(unreachable_failure(stderr), Some(code), "{stderr}");
    }
}

#[test]
fn a_hop_that_cannot_be_reached_is_never_blamed_on_the_target() {
    // A ProxyCommand's own ssh could not reach the jump host; the outer ssh saw its pipe close.
    let proxied = "ssh: connect to host 10.9.9.9 port 22: Operation timed out\r\n\
                   kex_exchange_identification: Connection closed by remote host\r\n\
                   Connection closed by UNKNOWN port 65535";
    assert_eq!(
        unreachable_failure(proxied),
        Some(ErrorCode::JumpHostUnreachable)
    );
    // Another host than the target, even without the proxy markers.
    let other = "ssh: connect to host 10.9.9.9 port 22: Connection refused";
    assert_eq!(
        unreachable_failure_for(other, Some("10.0.0.5")),
        Some(ErrorCode::JumpHostUnreachable)
    );
    assert_eq!(
        unreachable_failure_for(other, Some("10.9.9.9")),
        Some(ErrorCode::TargetUnreachableRefused)
    );
    let v6 = "ssh: connect to host 2001:db8::1 port 22: No route to host";
    assert_eq!(
        unreachable_failure_for(v6, Some("[2001:DB8::1]")),
        Some(ErrorCode::TargetUnreachableNoRoute)
    );
    assert_eq!(
        as_hop(ErrorCode::TargetUnreachableTimedOut),
        ErrorCode::JumpHostUnreachable
    );
    assert_eq!(as_hop(ErrorCode::TransportLost), ErrorCode::TransportLost);
}

#[test]
fn a_jump_host_that_cannot_reach_the_next_hop_names_its_cause() {
    assert_eq!(
        forward_failure("channel 2: open failed: connect failed: Connection refused"),
        Some(ErrorCode::TargetUnreachableRefused)
    );
    assert_eq!(
        forward_failure("x\nchannel 0: open failed: connect failed: Operation timed out\n"),
        Some(ErrorCode::TargetUnreachableTimedOut)
    );
    assert_eq!(
        forward_failure("channel 2: open failed: administratively prohibited: open failed"),
        None
    );
    assert_eq!(
        forward_failure("error: open failed: connect failed: Connection refused"),
        None
    );
}

#[test]
fn other_text_is_never_an_unreachable_host() {
    for stderr in [
        "",
        "Connection closed by 10.0.0.5 port 22",
        "kex_exchange_identification: read: Connection reset by peer",
        "client_loop: send disconnect: Broken pipe",
        // Not at the line start: a remote command's own text.
        "error: ssh: connect to host 10.0.0.5 port 22: Connection refused",
        "Error: Connection refused (127.0.0.1:4096)",
        // An unknown reason, or no port, is not classified.
        "ssh: connect to host 10.0.0.5 port 22: Something new",
        "ssh: connect to host 10.0.0.5: Connection refused",
        "ssh: connect to host 10.0.0.5 port x: Connection refused",
    ] {
        assert_eq!(unreachable_failure(stderr), None, "{stderr}");
    }
}

#[test]
fn unreachable_codes_are_the_connect_causes_and_the_jump_host() {
    assert!(is_unreachable(ErrorCode::TargetUnreachableTimedOut));
    assert!(is_unreachable(ErrorCode::TargetUnreachableRefused));
    assert!(is_unreachable(ErrorCode::TargetUnreachableNoRoute));
    assert!(is_unreachable(ErrorCode::JumpHostUnreachable));
    assert!(!is_unreachable(ErrorCode::TransportLost));
    assert!(!is_unreachable(ErrorCode::TargetHostUnresolved));
}
