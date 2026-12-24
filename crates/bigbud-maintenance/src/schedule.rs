use crate::protocol::{RetryInput, RetryResult, ScheduleInput, ScheduleResult};

const DAY_SECONDS: i64 = 86_400;

pub fn evaluate_schedule(input: &ScheduleInput) -> Result<ScheduleResult, &'static str> {
    validate_window(
        input.window_start_minute,
        input.window_end_minute,
        input.utc_offset_minutes,
    )?;
    if !matches!(input.interval_days, 1 | 3 | 7 | 14 | 30) {
        return Err("interval_days must be one of 1, 3, 7, 14, or 30");
    }

    let now = input.now_unix_seconds;
    let within_window = is_window_open(
        now,
        input.window_start_minute,
        input.window_end_minute,
        input.utc_offset_minutes,
    );
    let due_at = match input.last_successful_check_unix_seconds {
        Some(last) => last.saturating_add(i64::from(input.interval_days) * DAY_SECONDS),
        None => now,
    };
    let is_due = now >= due_at;
    let next_due = if is_due && within_window {
        Some(now)
    } else {
        let eligible_at = if is_due {
            next_window_start(
                now,
                input.window_start_minute,
                input.window_end_minute,
                input.utc_offset_minutes,
            )?
        } else {
            due_at.max(now)
        };
        Some(
            if is_window_open(
                eligible_at,
                input.window_start_minute,
                input.window_end_minute,
                input.utc_offset_minutes,
            ) {
                eligible_at
            } else {
                next_window_start(
                    eligible_at,
                    input.window_start_minute,
                    input.window_end_minute,
                    input.utc_offset_minutes,
                )?
            },
        )
    };

    Ok(ScheduleResult {
        is_due,
        within_window,
        next_due_unix_seconds: next_due,
    })
}

pub fn evaluate_retry(input: &RetryInput) -> Result<RetryResult, &'static str> {
    validate_window(
        input.window_start_minute,
        input.window_end_minute,
        input.utc_offset_minutes,
    )?;
    if input.jitter_seconds > 15 {
        return Err("jitter_seconds must be at most 15");
    }
    let delay = match input.attempts_completed {
        1 => 60_i64,
        2 => 300_i64,
        _ => {
            return Ok(RetryResult {
                should_retry: false,
                retry_at_unix_seconds: None,
                reason: Some("attempt limit reached".to_owned()),
            });
        }
    };
    if !input.transient_failure_before_effect {
        return Ok(RetryResult {
            should_retry: false,
            retry_at_unix_seconds: None,
            reason: Some("failure was not proven transient and pre-effect".to_owned()),
        });
    }

    let candidate = input
        .now_unix_seconds
        .saturating_add(delay + i64::from(input.jitter_seconds));
    let retry_at = if is_window_open(
        candidate,
        input.window_start_minute,
        input.window_end_minute,
        input.utc_offset_minutes,
    ) {
        candidate
    } else {
        next_window_start(
            candidate,
            input.window_start_minute,
            input.window_end_minute,
            input.utc_offset_minutes,
        )?
    };
    Ok(RetryResult {
        should_retry: true,
        retry_at_unix_seconds: Some(retry_at),
        reason: None,
    })
}

pub(crate) fn validate_window(start: u16, end: u16, offset: i16) -> Result<(), &'static str> {
    if start >= 1_440 || end >= 1_440 || start == end {
        return Err("window endpoints must be distinct minutes within a day");
    }
    if !(-840..=840).contains(&offset) {
        return Err("UTC offset must be within 14 hours");
    }
    Ok(())
}

fn is_window_open(now: i64, start: u16, end: u16, offset: i16) -> bool {
    let local_seconds = now.saturating_add(i64::from(offset) * 60);
    let local_minute = local_seconds.rem_euclid(DAY_SECONDS) / 60;
    if start < end {
        local_minute >= i64::from(start) && local_minute < i64::from(end)
    } else {
        local_minute >= i64::from(start) || local_minute < i64::from(end)
    }
}

fn next_window_start(now: i64, start: u16, end: u16, offset: i16) -> Result<i64, &'static str> {
    validate_window(start, end, offset)?;
    let local_now = now.saturating_add(i64::from(offset) * 60);
    let local_day = local_now.div_euclid(DAY_SECONDS);
    let local_second_of_day = local_now.rem_euclid(DAY_SECONDS);
    let start_seconds = i64::from(start) * 60;
    let local_target = if local_second_of_day < start_seconds {
        local_day
            .saturating_mul(DAY_SECONDS)
            .saturating_add(start_seconds)
    } else {
        local_day
            .saturating_add(1)
            .saturating_mul(DAY_SECONDS)
            .saturating_add(start_seconds)
    };
    Ok(local_target.saturating_sub(i64::from(offset) * 60))
}

#[cfg(test)]
#[path = "schedule.tests.rs"]
mod tests;
