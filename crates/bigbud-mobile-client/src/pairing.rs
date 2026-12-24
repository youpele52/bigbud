//! Phase-one wire checks. Session ownership, expiry and secret persistence are separate.
use crate::admission::Pin;
use bigbud_mobile_protocol::{MOBILE_WS_PATH, is_pairing_id};
use serde::Deserialize;

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Scope {
    ReadOnly,
    ApproveOnly,
    ThreadControl,
}

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum PairingError {
    #[error("malformed pairing response")]
    Invalid,
    #[error("pairing not available")]
    Unavailable,
    #[error("unexpected session destination or authorization")]
    Mismatch,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    pairing_id: String,
    scope: Scope,
    enabled: bool,
    available: bool,
    expires_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Exchange {
    session_id: String,
    session_token: String,
    scope: Scope,
    expires_at: String,
    websocket_url: String,
}

/// Never retain or export the token-bearing socket URL. Do not derive Debug or Serialize.
pub struct Session {
    pub id: String,
    pub scope: Scope,
    pub expires_at: String,
    token: String,
}
impl Session {
    /// Only for the Rust transport or secure credential adapter.
    pub fn token(&self) -> &str {
        &self.token
    }
}
fn decode<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<T, PairingError> {
    if bytes.len() > 256 * 1024 {
        return Err(PairingError::Invalid);
    }
    serde_json::from_slice(bytes).map_err(|_| PairingError::Invalid)
}

impl Offer {
    pub fn decode_status(bytes: &[u8], expected_id: &str) -> Result<Self, PairingError> {
        let offer: Offer = decode(bytes)?;
        if !is_pairing_id(expected_id)
            || offer.pairing_id != expected_id
            || offer.expires_at.trim().is_empty()
        {
            return Err(PairingError::Invalid);
        }
        if !offer.enabled || !offer.available {
            return Err(PairingError::Unavailable);
        }
        Ok(offer)
    }
    pub fn scope(&self) -> Scope {
        self.scope
    }
    pub fn expires_at(&self) -> &str {
        &self.expires_at
    }

    /// The v1 desktop emits UUID session IDs and tokens. Require the exact wire destination,
    /// including the channel port, rather than following an arbitrary server-provided URL.
    pub fn decode_exchange(self, bytes: &[u8], pin: &Pin) -> Result<Session, PairingError> {
        let response: Exchange = decode(bytes)?;
        if !is_pairing_id(&response.session_id)
            || !is_pairing_id(&response.session_token)
            || response.expires_at.trim().is_empty()
        {
            return Err(PairingError::Invalid);
        }
        let authority = pin
            .origin()
            .strip_prefix("https://")
            .ok_or(PairingError::Mismatch)?;
        let prefix = format!("wss://{authority}{MOBILE_WS_PATH}?token=");
        if self.scope != response.scope
            || response.websocket_url.strip_prefix(&prefix) != Some(response.session_token.as_str())
        {
            return Err(PairingError::Mismatch);
        }
        Ok(Session {
            id: response.session_id,
            scope: response.scope,
            expires_at: response.expires_at,
            token: response.session_token,
        })
    }
}
