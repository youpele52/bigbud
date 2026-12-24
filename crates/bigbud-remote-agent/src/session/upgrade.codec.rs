//! Maps terminal state onto the private handoff messages and back. Decoding rejects anything
//! it does not understand: the precheck runs it before the old program commits.

use bigbud_protocol::handoff as wire;

use crate::pty::{
    InputOutcome, InputReceipt, InputRecordTransfer, InputTransfer, LaunchOutcome, LaunchUnknown,
    PtyOutputChunk, PtyState, PtyTransfer,
};
use crate::terminal_policy::{ActivityTransfer, OwnerHint, ViewState};
use std::time::Duration;

fn digest(bytes: &[u8]) -> Option<[u8; 32]> {
    bytes.try_into().ok()
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

/// `None` for an outcome that is not settled; the export already refuses those.
fn outcome_to_wire(outcome: InputOutcome) -> Option<wire::InputOutcome> {
    use wire::input_outcome::Kind;
    let (kind, written) = match outcome {
        InputOutcome::Accepted | InputOutcome::Writing(_) => return None,
        InputOutcome::Written(count) => (Kind::Written, count),
        InputOutcome::FailedBeforeWrite => (Kind::FailedBeforeWrite, 0),
        InputOutcome::PartialUnknown(count) => (Kind::PartialUnknown, count),
        InputOutcome::NotAdmitted => (Kind::NotAdmitted, 0),
    };
    Some(wire::InputOutcome {
        kind: kind.into(),
        written: written as u64,
    })
}

fn outcome_from_wire(outcome: Option<&wire::InputOutcome>) -> Option<InputOutcome> {
    use wire::input_outcome::Kind;
    let outcome = outcome?;
    let written = usize::try_from(outcome.written).ok()?;
    match outcome.kind() {
        Kind::Unspecified => None,
        Kind::Written => Some(InputOutcome::Written(written)),
        Kind::FailedBeforeWrite => Some(InputOutcome::FailedBeforeWrite),
        Kind::PartialUnknown => Some(InputOutcome::PartialUnknown(written)),
        Kind::NotAdmitted => Some(InputOutcome::NotAdmitted),
    }
}

fn input_to_wire(input: InputTransfer) -> Option<wire::Input> {
    let records = input
        .records
        .into_iter()
        .map(|record| {
            Some(wire::InputRecord {
                sequence: record.sequence,
                digest: record.digest.to_vec(),
                outcome: Some(outcome_to_wire(record.outcome)?),
                age_ms: millis(record.age),
            })
        })
        .collect::<Option<Vec<_>>>()?;
    let receipt = match input.receipt {
        Some(receipt) => Some(wire::InputReceipt {
            sequence: receipt.sequence,
            sha256: receipt.sha256.to_vec(),
            byte_length: receipt.byte_length as u64,
            outcome: Some(outcome_to_wire(receipt.outcome)?),
        }),
        None => None,
    };
    Some(wire::Input {
        identity: input.identity,
        high_water: input.high_water,
        expired_through: input.expired_through,
        fenced: input.fenced,
        records,
        receipt,
    })
}

fn input_from_wire(input: wire::Input) -> Option<InputTransfer> {
    let records = input
        .records
        .iter()
        .map(|record| {
            Some(InputRecordTransfer {
                sequence: record.sequence,
                digest: digest(&record.digest)?,
                outcome: outcome_from_wire(record.outcome.as_ref())?,
                age: Duration::from_millis(record.age_ms),
            })
        })
        .collect::<Option<Vec<_>>>()?;
    let receipt = match input.receipt {
        Some(receipt) => Some(InputReceipt {
            sequence: receipt.sequence,
            sha256: digest(&receipt.sha256)?,
            byte_length: usize::try_from(receipt.byte_length).ok()?,
            outcome: outcome_from_wire(receipt.outcome.as_ref())?,
            // Recomputed on every read of the receipt.
            writer_usable: false,
        }),
        None => None,
    };
    Some(InputTransfer {
        identity: input.identity,
        high_water: input.high_water,
        expired_through: input.expired_through,
        fenced: input.fenced,
        records,
        receipt,
    })
}

/// The PTY part of a terminal record; the caller adds the session and lifecycle parts.
pub(super) fn pty_to_wire(pty: PtyTransfer, master_fd: Option<i32>) -> Option<wire::Terminal> {
    use wire::terminal::{LaunchUnknown as Launch, State};
    let LaunchOutcome::Unconfirmed(launch) = pty.launch_outcome;
    Some(wire::Terminal {
        id: pty.id,
        pid: pty.pid,
        state: match pty.state {
            PtyState::Running => State::Running,
            PtyState::Exited => State::Exited,
            PtyState::Closed => State::Closed,
        }
        .into(),
        launch: match launch {
            LaunchUnknown::ChannelClosed => Launch::ChannelClosed,
            LaunchUnknown::Timeout => Launch::Timeout,
            LaunchUnknown::PartialReceipt => Launch::PartialReceipt,
            LaunchUnknown::MalformedReceipt => Launch::MalformedReceipt,
            LaunchUnknown::ChannelError => Launch::ChannelError,
        }
        .into(),
        next_sequence: pty.next_sequence,
        first_retained_sequence: pty.first_retained_sequence,
        retention_bytes: pty.retention_bytes as u64,
        output: pty
            .output
            .iter()
            .map(|chunk| chunk.bytes.to_vec())
            .collect(),
        exit_code: pty.exit_code,
        signal: pty.signal,
        reaped: pty.reaped.map(|(code, signal)| wire::Exit { code, signal }),
        master_fd,
        input: Some(input_to_wire(pty.input)?),
        ..Default::default()
    })
}

/// Takes the PTY part out of `terminal`. Output sequences must be consecutive up to the next.
pub(super) fn pty_from_wire(terminal: &mut wire::Terminal) -> Option<PtyTransfer> {
    use wire::terminal::{LaunchUnknown as Launch, State};
    let first = terminal.first_retained_sequence;
    let output = std::mem::take(&mut terminal.output)
        .into_iter()
        .zip(first..)
        .map(|(bytes, sequence)| PtyOutputChunk {
            sequence,
            bytes: bytes.into(),
        })
        .collect::<Vec<_>>();
    if first == 0 || first.checked_add(output.len() as u64) != Some(terminal.next_sequence) {
        return None;
    }
    let state = match terminal.state() {
        State::Unspecified => return None,
        State::Running => PtyState::Running,
        State::Exited => PtyState::Exited,
        State::Closed => PtyState::Closed,
    };
    if terminal.id.is_empty()
        || terminal.pid <= 1
        || terminal.master_fd.is_some() != (state == PtyState::Running)
    {
        return None;
    }
    Some(PtyTransfer {
        id: terminal.id.clone(),
        pid: terminal.pid,
        state,
        launch_outcome: LaunchOutcome::Unconfirmed(match terminal.launch() {
            Launch::Unspecified => return None,
            Launch::ChannelClosed => LaunchUnknown::ChannelClosed,
            Launch::Timeout => LaunchUnknown::Timeout,
            Launch::PartialReceipt => LaunchUnknown::PartialReceipt,
            Launch::MalformedReceipt => LaunchUnknown::MalformedReceipt,
            Launch::ChannelError => LaunchUnknown::ChannelError,
        }),
        next_sequence: terminal.next_sequence,
        first_retained_sequence: first,
        retention_bytes: usize::try_from(terminal.retention_bytes).ok()?,
        output,
        exit_code: terminal.exit_code,
        signal: terminal.signal,
        reaped: terminal.reaped.map(|exit| (exit.code, exit.signal)),
        input: input_from_wire(terminal.input.take()?)?,
    })
}

pub(in crate::session) fn activity_to_wire(activity: ActivityTransfer) -> wire::Activity {
    use wire::activity::OwnerHint as Hint;
    wire::Activity {
        created_at: activity.created_at,
        last_input: activity.last_input,
        last_output: activity.last_output,
        resize_applied_at: activity.resize_applied_at,
        visible: activity.view == ViewState::Visible,
        last_focus: activity.last_focus,
        last_focus_end: activity.last_focus_end,
        keep_open_at: activity.keep_open_at,
        foreground_program: activity.foreground_program,
        owner_hint: match activity.owner_hint {
            None => Hint::Unspecified,
            Some(OwnerHint::Busy) => Hint::Busy,
            Some(OwnerHint::Idle) => Hint::Idle,
            Some(OwnerHint::Unknown) => Hint::Unknown,
        }
        .into(),
        busy_changed_at: activity.busy_changed_at,
        warning: activity
            .warning
            .map(|(period, closes_at)| wire::IdleWarning { period, closes_at }),
    }
}

pub(in crate::session) fn activity_from_wire(
    managed: bool,
    activity: &wire::Activity,
) -> ActivityTransfer {
    use wire::activity::OwnerHint as Hint;
    ActivityTransfer {
        managed,
        created_at: activity.created_at,
        last_input: activity.last_input,
        last_output: activity.last_output,
        resize_applied_at: activity.resize_applied_at,
        view: if activity.visible {
            ViewState::Visible
        } else {
            ViewState::Hidden
        },
        last_focus: activity.last_focus,
        last_focus_end: activity.last_focus_end,
        keep_open_at: activity.keep_open_at,
        foreground_program: activity.foreground_program,
        owner_hint: match activity.owner_hint() {
            Hint::Unspecified => None,
            Hint::Busy => Some(OwnerHint::Busy),
            Hint::Idle => Some(OwnerHint::Idle),
            Hint::Unknown => Some(OwnerHint::Unknown),
        },
        busy_changed_at: activity.busy_changed_at,
        warning: activity
            .warning
            .map(|warning| (warning.period, warning.closes_at)),
    }
}
