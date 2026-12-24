//! Wire constants and validation shared by the mobile gateway and outbound clients.
#![forbid(unsafe_code)]

pub const PAIRING_PREFIX: &str = "/api/mobile/pairing/";
pub const EXCHANGE_SUFFIX: &str = "/exchange";
pub const MOBILE_HANDSHAKE_PATH: &str = "/api/mobile/handshake";
pub const MOBILE_WS_PATH: &str = "/mobile-ws";
pub const DEFAULT_CLIENT_SEND_BYTES: usize = 1024 * 1024;
pub const DEFAULT_CLIENT_RECEIVE_BYTES: usize = 4 * 1024 * 1024;
const MAX_PAIRING_ID_LEN: usize = 128;

pub fn is_pairing_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_PAIRING_ID_LEN
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// Parse the gateway's HTTPS origin grammar. Preserve explicit ports, including 443.
/// This is not a DNS, certificate or host pin check.
pub fn https_authority(value: &str) -> Option<String> {
    let host = value.strip_prefix("https://")?;
    let host = host.strip_suffix('/').unwrap_or(host);
    let (name, port) = match host.rsplit_once(':') {
        Some((name, port)) => (name, Some(port)),
        None => (host, None),
    };
    let name_ok = !name.is_empty()
        && name.len() <= 253
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'.');
    let port_ok = port.is_none_or(|port| port.parse::<u16>().is_ok_and(|port| port > 0));
    (name_ok && port_ok).then(|| host.to_ascii_lowercase())
}
