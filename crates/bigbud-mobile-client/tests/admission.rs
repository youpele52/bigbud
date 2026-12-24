#![expect(
    clippy::panic_in_result_fn,
    reason = "test assertions report mismatches; ? propagates setup failures"
)]

use bigbud_mobile_client::admission::{Admission, Rejection, inspect};
use serde_json::{Value, json};
const ORIGIN: &str = "https://desktop.example:8443";
fn descriptor() -> Value {
    json!({
        "handshakeRevision": 1, "mobileRpcRevision": 1, "backendVersion": "test", "mobileCapable": true,
        "installationFingerprint": format!("sha256:{}", "a".repeat(64)),
        "authority": {"authorityId": "1".repeat(32), "keyFingerprint": format!("sha256:{}", "2".repeat(64)), "keyEpoch": 1}
    })
}
#[test]
fn first_seen_then_match_only_for_the_exact_origin_and_pin() -> Result<(), Rejection> {
    let source = descriptor().to_string();
    let Admission::FirstSeen(pin) = inspect(ORIGIN, source.as_bytes(), None)? else {
        return Err(Rejection::Invalid);
    };
    assert!(matches!(
        inspect(ORIGIN, source.as_bytes(), Some(&pin)),
        Ok(Admission::Match)
    ));
    for origin in [
        "https://desktop.example",
        "https://desktop.example:8444",
        "http://desktop.example:8443",
        "https://desktop.example:8443@other.example",
    ] {
        assert_eq!(
            inspect(origin, source.as_bytes(), Some(&pin)).err(),
            Some(Rejection::Origin)
        );
    }
    for (field, value, reason) in [
        ("/handshakeRevision", json!(2), Rejection::Unsupported),
        ("/mobileRpcRevision", json!(2), Rejection::Unsupported),
        ("/mobileCapable", json!(false), Rejection::Unavailable),
        (
            "/installationFingerprint",
            json!(format!("sha256:{}", "0".repeat(64))),
            Rejection::DuplicateAuthority,
        ),
        (
            "/authority/authorityId",
            json!("2".repeat(32)),
            Rejection::AuthorityChanged,
        ),
        (
            "/authority/keyFingerprint",
            json!("unknown"),
            Rejection::Invalid,
        ),
        ("/authority/keyEpoch", json!(2), Rejection::KeyMismatch),
        ("/authority/keyEpoch", json!(0), Rejection::Invalid),
    ] {
        let mut d = descriptor();
        *d.pointer_mut(field).ok_or(Rejection::Invalid)? = value;
        assert_eq!(
            inspect(ORIGIN, d.to_string().as_bytes(), Some(&pin)).err(),
            Some(reason)
        );
    }
    let mut rotated = descriptor();
    *rotated
        .pointer_mut("/authority/keyEpoch")
        .ok_or(Rejection::Invalid)? = json!(2);
    *rotated
        .pointer_mut("/authority/keyFingerprint")
        .ok_or(Rejection::Invalid)? = json!(format!("sha256:{}", "3".repeat(64)));
    assert_eq!(
        inspect(ORIGIN, rotated.to_string().as_bytes(), Some(&pin)).err(),
        Some(Rejection::KeyRotated)
    );
    Ok(())
}
#[test]
fn legacy_and_oversized_descriptors_are_not_admitted() {
    for response in [
        b"<html>legacy</html>".as_slice(),
        b"{}",
        &vec![b' '; 256 * 1024 + 1],
    ] {
        assert_eq!(
            inspect(ORIGIN, response, None).err(),
            Some(Rejection::Invalid)
        );
    }
}

#[test]
fn exchange_requires_the_approved_authority_channel_scope_and_token()
-> Result<(), Box<dyn std::error::Error>> {
    use bigbud_mobile_client::pairing::{Offer, PairingError};
    let Admission::FirstSeen(pin) = inspect(ORIGIN, descriptor().to_string().as_bytes(), None)?
    else {
        return Err(Rejection::Invalid.into());
    };
    let offer = || {
        Offer::decode_status(br#"{"pairingId":"id","scope":"read-only","expiresAt":"2030-01-01T00:00:00Z","enabled":true,"available":true}"#,"id")
    };
    let exchange = |url: &str, scope: &str| {
        json!({"sessionId":"sid","sessionToken":"example","scope":scope,"expiresAt":"2030-01-01T00:00:00Z","websocketUrl":url}).to_string()
    };
    let valid = "wss://desktop.example:8443/mobile-ws?token=example";
    assert_eq!(
        offer()?
            .decode_exchange(exchange(valid, "read-only").as_bytes(), &pin)?
            .token(),
        "example"
    );
    for wrong in [
        "ws://desktop.example:8443/mobile-ws?token=example",
        "wss://desktop.example/mobile-ws?token=example",
        "wss://desktop.example:8443@other.example/mobile-ws?token=example",
        "wss://desktop.example:8443/mobile-ws?token=other",
    ] {
        assert_eq!(
            offer()?
                .decode_exchange(exchange(wrong, "read-only").as_bytes(), &pin)
                .err(),
            Some(PairingError::Mismatch)
        );
    }
    assert_eq!(
        offer()?
            .decode_exchange(exchange(valid, "thread-control").as_bytes(), &pin)
            .err(),
        Some(PairingError::Mismatch)
    );
    Ok(())
}
