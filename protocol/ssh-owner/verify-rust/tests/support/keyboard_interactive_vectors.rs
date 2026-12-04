//! U26 keyboard-interactive login vectors (Request 204–206, Reply 113,
//! ErrorCode 86–87; v1.keyboard_interactive.proto), encoded independently with
//! prost. No frame carries an answer.

use std::collections::BTreeMap;

use super::{assert_frame, reply, request, v1};
use v1::{reply::Outcome, request::Operation};

pub(super) fn verify(values: &mut BTreeMap<&str, Vec<u8>>) {
    let lease = vec![0xd2; 32];
    let error = |code: v1::ErrorCode| {
        reply(Outcome::Error(v1::Error {
            code: code.into(),
            jump_failure: None,
        }))
    };
    for (name, payload) in [
        (
            "keyboard_interactive_begin",
            request(Operation::KeyboardInteractiveBegin(
                v1::KeyboardInteractiveBegin {
                    lease: lease.clone(),
                },
            )),
        ),
        (
            "keyboard_interactive_answer",
            request(Operation::KeyboardInteractiveAnswer(
                v1::KeyboardInteractiveAnswer {
                    lease: lease.clone(),
                    round: 2,
                },
            )),
        ),
        (
            "keyboard_interactive_cancel",
            request(Operation::KeyboardInteractiveCancel(
                v1::KeyboardInteractiveCancel {
                    lease: lease.clone(),
                },
            )),
        ),
        (
            "keyboard_interactive_prompt",
            reply(Outcome::KeyboardInteractivePrompt(
                v1::KeyboardInteractivePrompt {
                    lease: lease.clone(),
                    round: 2,
                    name: String::new(),
                    instruction: String::new(),
                    prompt: "(u@h) Verification code: ".into(),
                    echo: false,
                    attempts_remaining: 3,
                    socket_path: "/tmp/bigbud-oc1-0123456789abcdef/s".into(),
                    answer_deadline_ms: 120_000,
                },
            )),
        ),
        (
            "error_keyboard_interactive_prompt_expired",
            error(v1::ErrorCode::KeyboardInteractivePromptExpired),
        ),
        (
            "error_keyboard_interactive_prompt_limit",
            error(v1::ErrorCode::KeyboardInteractivePromptLimit),
        ),
    ] {
        assert_frame(values, name, payload);
    }
}
