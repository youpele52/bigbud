use bigbud_mobile_gateway::{
    ExternalOrigin, Limits,
    route::{Route, classify},
};
use bigbud_mobile_protocol::{
    DEFAULT_CLIENT_RECEIVE_BYTES, DEFAULT_CLIENT_SEND_BYTES, EXCHANGE_SUFFIX,
    MOBILE_HANDSHAKE_PATH, MOBILE_WS_PATH, PAIRING_PREFIX, https_authority, is_pairing_id,
};

#[test]
fn gateway_and_client_share_origin_rules_without_losing_channel_ports() {
    for (input, expected) in [
        ("https://Desk.TS.net:8443/", Some("desk.ts.net:8443")),
        ("https://D:443", Some("d:443")),
        ("https://d", Some("d")),
        ("https://d:65535", Some("d:65535")),
        ("https://d:0", None),
        ("https://d:65536", None),
        ("http://d", None),
        ("https://user@d", None),
        ("https://d/a", None),
        ("https://d#fragment", None),
        ("https://d?query", None),
        ("https://d//", None),
    ] {
        assert_eq!(https_authority(input).as_deref(), expected);
        assert_eq!(
            ExternalOrigin::parse(input)
                .ok()
                .as_ref()
                .map(ExternalOrigin::host),
            expected
        );
    }
}

#[test]
fn gateway_and_client_agree_on_endpoints_and_pairing_boundaries() {
    assert_eq!(
        classify("GET", MOBILE_HANDSHAKE_PATH),
        Ok(Route::MobileHandshake)
    );
    assert_eq!(
        classify("GET", &format!("{MOBILE_WS_PATH}?token=test")),
        Ok(Route::MobileWs)
    );
    for (id, allowed) in [
        ("aZ-_0", true),
        (&"a".repeat(128), true),
        (&"a".repeat(129), false),
        ("", false),
        ("a.b", false),
        ("é", false),
        ("a/b", false),
    ] {
        assert_eq!(is_pairing_id(id), allowed);
        let path = format!("{PAIRING_PREFIX}{id}");
        assert_eq!(classify("GET", &path).is_ok(), allowed);
        assert_eq!(
            classify("POST", &format!("{path}{EXCHANGE_SUFFIX}")).is_ok(),
            allowed
        );
    }
}

#[test]
fn gateway_inbound_is_client_send() {
    let limits = Limits::default();
    assert_eq!(DEFAULT_CLIENT_SEND_BYTES, 1_048_576);
    assert_eq!(DEFAULT_CLIENT_RECEIVE_BYTES, 4_194_304);
    assert_eq!(
        limits.max_inbound_ws_message_bytes,
        DEFAULT_CLIENT_SEND_BYTES
    );
    assert_eq!(
        limits.max_outbound_ws_message_bytes,
        DEFAULT_CLIENT_RECEIVE_BYTES
    );
}
