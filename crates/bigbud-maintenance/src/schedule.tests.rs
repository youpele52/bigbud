use super::{evaluate_retry, evaluate_schedule};
use crate::protocol::{RetryInput, ScheduleInput};

#[test]
fn schedule_defers_due_work_until_the_next_window() {
    let result = evaluate_schedule(&ScheduleInput {
        now_unix_seconds: 0,
        last_successful_check_unix_seconds: Some(-3 * 86_400),
        interval_days: 3,
        window_start_minute: 120,
        window_end_minute: 300,
        utc_offset_minutes: 0,
    });
    assert!(result.is_ok());
    let Ok(result) = result else {
        return;
    };
    assert!(result.is_due);
    assert!(!result.within_window);
    assert_eq!(result.next_due_unix_seconds, Some(7_200));
}

#[test]
fn overnight_window_and_fixed_offset_are_respected() {
    let result = evaluate_schedule(&ScheduleInput {
        now_unix_seconds: 23 * 3_600,
        last_successful_check_unix_seconds: None,
        interval_days: 1,
        window_start_minute: 22 * 60,
        window_end_minute: 2 * 60,
        utc_offset_minutes: 60,
    });
    assert!(result.is_ok());
    let Ok(result) = result else {
        return;
    };
    assert!(result.within_window);
    assert!(result.is_due);
}

#[test]
fn retry_is_bounded_and_only_for_pre_effect_transient_errors() {
    let retry = evaluate_retry(&RetryInput {
        now_unix_seconds: 0,
        attempts_completed: 1,
        transient_failure_before_effect: true,
        jitter_seconds: 15,
        window_start_minute: 0,
        window_end_minute: 1_439,
        utc_offset_minutes: 0,
    });
    assert!(retry.is_ok());
    let Ok(retry) = retry else {
        return;
    };
    assert!(retry.should_retry);
    assert_eq!(retry.retry_at_unix_seconds, Some(75));

    let rejected = evaluate_retry(&RetryInput {
        now_unix_seconds: 0,
        attempts_completed: 1,
        transient_failure_before_effect: false,
        jitter_seconds: 0,
        window_start_minute: 0,
        window_end_minute: 1_439,
        utc_offset_minutes: 0,
    });
    assert!(rejected.is_ok());
    let Ok(rejected) = rejected else {
        return;
    };
    assert!(!rejected.should_retry);
}

#[test]
fn schedule_rejects_equal_or_invalid_window_endpoints() {
    let result = evaluate_schedule(&ScheduleInput {
        now_unix_seconds: 0,
        last_successful_check_unix_seconds: None,
        interval_days: 3,
        window_start_minute: 120,
        window_end_minute: 120,
        utc_offset_minutes: 0,
    });
    assert!(result.is_err());
}
