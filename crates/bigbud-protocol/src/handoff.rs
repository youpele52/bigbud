//! The private file a terminal host leaves for the program that replaces it
//! (`protocol/terminal-handoff/v1.proto`), and plain encoding for messages stored inside it.

use prost::Message;

pub use crate::generated::terminal_handoff_v1::*;

/// The newest [`HostHandoff::format`] this build writes and reads.
pub const HANDOFF_FORMAT: u32 = 1;

pub fn encode_message(message: &impl Message) -> Vec<u8> {
    message.encode_to_vec()
}

/// `None` for bytes that are not a valid `M`.
pub fn decode_message<M: Message + Default>(bytes: &[u8]) -> Option<M> {
    M::decode(bytes).ok()
}
