use super::*;

fn event(kind: Kind, session: &str, prompt: Option<&str>) -> Event {
    Event {
        kind,
        session: session.into(),
        prompt: prompt.map(str::to_owned),
    }
}

#[test]
fn completion_requires_current_session_and_prompt_and_is_consumed_once() {
    let mut state = Correlation::default();
    assert_eq!(
        state.accept(event(Kind::TurnStart, "root", Some("p1"))),
        None
    );
    state.accept(event(Kind::SessionStart, "root", None));
    state.accept(event(Kind::SessionStart, "other", None));
    assert_eq!(
        state.accept(event(Kind::TurnStart, "root", Some("p1"))),
        Some(Correlated::Started(1))
    );
    assert_eq!(
        state.accept(event(Kind::TurnStart, "root", Some("p2"))),
        Some(Correlated::Started(2))
    );
    for (session, prompt) in [("root", "p1"), ("other", "p2")] {
        assert_eq!(
            state.accept(event(Kind::TurnFinished, session, Some(prompt))),
            None
        );
    }
    assert_eq!(
        state.accept(event(Kind::TurnStart, "root", Some("p1"))),
        None
    );
    assert_eq!(
        state.accept(event(Kind::TurnFinished, "root", Some("p2"))),
        Some(Correlated::Finished(2))
    );
    assert_eq!(
        state.accept(event(Kind::TurnFinished, "root", Some("p2"))),
        None
    );
}

#[test]
fn failure_and_exit_do_not_reopen_the_launch() {
    let mut state = Correlation::default();
    state.accept(event(Kind::SessionStart, "root", None));
    state.accept(event(Kind::TurnStart, "root", Some("p")));
    assert_eq!(
        state.accept(event(Kind::TurnFailed, "root", Some("p"))),
        Some(Correlated::Failed(1))
    );
    assert_eq!(
        state.accept(event(Kind::TurnFinished, "root", Some("p"))),
        None
    );
    assert_eq!(
        state.accept(event(Kind::SessionEnd, "root", None)),
        Some(Correlated::Exited)
    );
    assert_eq!(
        state.accept(event(Kind::TurnStart, "root", Some("next"))),
        None
    );
}

#[test]
fn correlation_capacity_marks_observation_unknown_without_completion() {
    use bigbud_terminal::hooks::{Observation, Status};
    let mut correlation = Correlation::default();
    let mut pane = Observation::new(1);
    let start = correlation.accept(event(Kind::SessionStart, "root", None));
    assert_eq!(
        start
            .and_then(|fact| pane.apply(1, fact.into()))
            .map(|update| update.snapshot.status),
        Some(Status::Idle)
    );
    for i in 0..MAX_TURNS {
        let next = correlation.accept(event(Kind::TurnStart, "root", Some(&format!("p{i}"))));
        assert_eq!(
            next.and_then(|fact| pane.apply(1, fact.into()))
                .map(|update| update.snapshot.status),
            Some(Status::Working)
        );
    }
    let overflow = correlation.accept(event(Kind::TurnStart, "root", Some("overflow")));
    assert_eq!(overflow, Some(Correlated::Degraded));
    let update = overflow.and_then(|fact| pane.apply(1, fact.into()));
    assert_eq!(
        update.map(|item| (item.snapshot.status, item.completed_turn)),
        Some((Status::Unknown, None))
    );
    assert_eq!(
        correlation.accept(event(Kind::TurnFinished, "root", Some("overflow"))),
        None
    );
}

#[test]
fn sanitized_payloads_drive_one_completion_without_preserving_content() {
    use super::super::terminal_hook_claude::normalize;
    use bigbud_terminal::hooks::{Observation, Status};

    let mut correlation = Correlation::default();
    let mut pane = Observation::new(1);
    let mut accept = |payload: &[u8]| {
        normalize(payload)
            .and_then(|event| correlation.accept(event))
            .and_then(|fact| pane.apply(1, fact.into()))
    };
    assert_eq!(
        accept(br#"{"hook_event_name":"SessionStart","session_id":"s","cwd":"private"}"#)
            .map(|update| update.snapshot.status),
        Some(Status::Idle)
    );
    assert_eq!(accept(br#"{"hook_event_name":"UserPromptSubmit","session_id":"s","prompt_id":"p","prompt":"private"}"#).map(|update| update.snapshot.status), Some(Status::Working));
    let stop = br#"{"hook_event_name":"Stop","session_id":"s","prompt_id":"p","last_assistant_message":"private"}"#;
    assert_eq!(
        accept(stop).and_then(|update| update.completed_turn),
        Some(1)
    );
    assert_eq!(accept(stop), None);
}

#[test]
fn approval_is_bound_to_the_active_prompt_and_resolves_once() {
    let mut state = Correlation::default();
    state.accept(event(Kind::SessionStart, "root", None));
    assert_eq!(
        state.accept(event(Kind::ApprovalShown, "root", Some("p"))),
        None
    );
    state.accept(event(Kind::TurnStart, "root", Some("p")));
    assert_eq!(state.accept(event(Kind::ToolDone, "root", Some("p"))), None);
    assert_eq!(
        state.accept(event(Kind::ApprovalShown, "root", Some("other"))),
        None
    );
    assert_eq!(
        state.accept(event(Kind::ApprovalShown, "root", Some("p"))),
        Some(Correlated::ApprovalRequested(1, 1))
    );
    assert_eq!(
        state.accept(event(Kind::ApprovalShown, "root", Some("p"))),
        None
    );
    assert_eq!(
        state.accept(event(Kind::ToolDone, "root", Some("p"))),
        Some(Correlated::ApprovalResolved(1, 1))
    );
    assert_eq!(state.accept(event(Kind::ToolDone, "root", Some("p"))), None);
    // Older clients without Interrupt recover on the next prompt.
    state.accept(event(Kind::ApprovalShown, "root", Some("p")));
    assert_eq!(
        state.accept(event(Kind::TurnStart, "root", Some("q"))),
        Some(Correlated::Started(2))
    );
    assert_eq!(state.accept(event(Kind::ToolDone, "root", Some("q"))), None);
}

#[test]
fn approval_facts_drive_the_reducer() {
    use bigbud_terminal::hooks::{Fact, Observation, Status};
    let mut pane = Observation::new(1);
    pane.apply(1, Fact::Observed);
    pane.apply(1, Correlated::Started(1).into());
    let status = |update: Option<bigbud_terminal::hooks::Update>| update.map(|u| u.snapshot.status);
    assert_eq!(
        status(pane.apply(1, Correlated::ApprovalRequested(1, 1).into())),
        Some(Status::NeedsApproval)
    );
    assert_eq!(
        status(pane.apply(1, Correlated::ApprovalResolved(1, 1).into())),
        Some(Status::Working)
    );
    assert_eq!(
        status(pane.apply(1, Correlated::Finished(1).into())),
        Some(Status::Finished)
    );
}

#[test]
fn notify_and_stop_for_one_turn_complete_once_in_either_order() {
    let mut hooks = Correlation::default();
    hooks.accept(event(Kind::SessionStart, "thr", None));
    hooks.accept(event(Kind::TurnStart, "thr", Some("t1")));
    assert_eq!(
        hooks.accept(event(Kind::TurnFinished, "thr", Some("t1"))),
        Some(Correlated::Finished(1))
    );
    assert_eq!(
        hooks.accept(event(Kind::TurnFinished, "thr", Some("t1"))),
        None
    );
    hooks.accept(event(Kind::TurnStart, "thr", Some("t2")));
    assert_eq!(
        hooks.accept(event(Kind::TurnInterrupted, "thr", Some("t2"))),
        Some(Correlated::Interrupted(2))
    );
    assert_eq!(
        hooks.accept(event(Kind::TurnFinished, "thr", Some("t2"))),
        None
    );

    // Untrusted hooks: notify alone binds the session and completes each turn once.
    let mut notify = Correlation::default();
    assert_eq!(
        notify.accept(event(Kind::TurnFinished, "thr", Some("a"))),
        Some(Correlated::Finished(1))
    );
    assert_eq!(
        notify.accept(event(Kind::TurnFinished, "thr", Some("a"))),
        None
    );
    assert_eq!(
        notify.accept(event(Kind::TurnFinished, "other", Some("b"))),
        None
    );
    assert_eq!(
        notify.accept(event(Kind::TurnFinished, "thr", Some("b"))),
        Some(Correlated::Finished(2))
    );
}

#[test]
fn keyless_turns_bind_only_to_a_keyless_active_turn() {
    let mut state = Correlation::default();
    state.accept(event(Kind::SessionStart, "s", None));
    assert_eq!(state.accept(event(Kind::TurnFinished, "s", None)), None);
    assert_eq!(
        state.accept(event(Kind::TurnStart, "s", None)),
        Some(Correlated::Started(1))
    );
    assert_eq!(
        state.accept(event(Kind::ApprovalShown, "s", None)),
        Some(Correlated::ApprovalRequested(1, 1))
    );
    assert_eq!(
        state.accept(event(Kind::ToolDone, "s", None)),
        Some(Correlated::ApprovalResolved(1, 1))
    );
    assert_eq!(
        state.accept(event(Kind::TurnFinished, "s", None)),
        Some(Correlated::Finished(1))
    );
    assert_eq!(state.accept(event(Kind::TurnFinished, "s", None)), None);
    assert_eq!(
        state.accept(event(Kind::TurnStart, "s", None)),
        Some(Correlated::Started(2))
    );
    assert_eq!(
        state.accept(event(Kind::TurnFailed, "s", None)),
        Some(Correlated::Failed(2))
    );
    // A keyed turn is never closed by a keyless event.
    state.accept(event(Kind::TurnStart, "s", Some("p")));
    assert_eq!(state.accept(event(Kind::TurnFinished, "s", None)), None);
}

#[test]
fn mixed_candidates_require_a_fresh_display_after_a_sibling_finishes() {
    for (done, expected) in [
        (Kind::ToolDone, Correlated::QuestionRequested(1, 1)),
        (Kind::QuestionDone, Correlated::ApprovalRequested(1, 1)),
    ] {
        let mut state = Correlation::default();
        state.accept(event(Kind::SessionStart, "root", None));
        let mut apply = |kind| state.accept(event(kind, "root", Some("p")));
        assert_eq!(apply(Kind::TurnStart), Some(Correlated::Started(1)));
        assert_eq!(apply(Kind::ClaudeApprovalCandidate), None);
        assert_eq!(apply(Kind::ClaudeQuestionCandidate), None);
        assert_eq!(apply(Kind::ApprovalShown), None);
        assert_eq!(apply(done), None);
        assert_eq!(apply(Kind::ApprovalShown), Some(expected));
        assert_eq!(apply(Kind::ApprovalShown), None);
    }
}
