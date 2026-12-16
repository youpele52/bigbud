use super::SessionError;
use crate::recognition::RecognitionError;
use std::sync::atomic::Ordering;
use transcribe_cpp::CancelToken;

pub(super) fn append_audio(
    audio: &mut Vec<f32>,
    pending: &mut Vec<f32>,
    chunk: &[f32],
    maximum: usize,
) -> Result<(), SessionError> {
    let remaining = maximum.saturating_sub(audio.len());
    let retain = chunk
        .get(..chunk.len().min(remaining))
        .ok_or(SessionError::TooLong)?;
    audio.extend_from_slice(retain);
    pending.extend_from_slice(retain);
    Ok(())
}

pub(super) fn can_emit_partial(
    stop_requested: &std::sync::atomic::AtomicBool,
    cancel: &CancelToken,
) -> bool {
    !stop_requested.load(Ordering::Acquire) && !cancel.is_cancelled()
}

pub(super) fn final_text(
    live: Option<Result<String, RecognitionError>>,
    cancel: &CancelToken,
    batch: impl FnOnce() -> Result<String, RecognitionError>,
) -> Result<String, SessionError> {
    if cancel.is_cancelled() {
        return Ok(String::new());
    }
    let text = match live {
        Some(Ok(text)) if !text.trim().is_empty() => text,
        _ => batch()?,
    };
    if cancel.is_cancelled() {
        return Ok(String::new());
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::{RecognitionError, append_audio, can_emit_partial, final_text};
    use std::sync::atomic::AtomicBool;
    use transcribe_cpp::CancelToken;

    #[test]
    fn batch_recovers_only_missing_empty_or_failed_live_results() {
        let cancel = CancelToken::new();
        for live in [
            None,
            Some(Ok("  ".into())),
            Some(Err(RecognitionError::InvalidAudio)),
        ] {
            assert_eq!(
                final_text(live, &cancel, || Ok("batch".into())).unwrap(),
                "batch"
            );
        }
        let live = Some(Ok("live".into()));
        assert_eq!(
            final_text(live, &cancel, || panic!("unexpected retry")).unwrap(),
            "live"
        );
    }

    #[test]
    fn cancellation_prevents_retry_and_suppresses_late_batch_text() {
        let cancel = CancelToken::new();
        let late = final_text(None, &cancel, || {
            cancel.cancel();
            Ok("late".into())
        });
        assert_eq!(late.unwrap(), "");
        assert_eq!(
            final_text(None, &cancel, || panic!("unexpected retry")).unwrap(),
            ""
        );
    }

    #[test]
    fn stop_suppresses_partials_while_cancel_also_suppresses_them() {
        let stop_requested = AtomicBool::new(false);
        let cancel = CancelToken::new();
        assert!(can_emit_partial(&stop_requested, &cancel));

        stop_requested.store(true, std::sync::atomic::Ordering::Release);
        assert!(!can_emit_partial(&stop_requested, &cancel));

        stop_requested.store(false, std::sync::atomic::Ordering::Release);
        cancel.cancel();
        assert!(!can_emit_partial(&stop_requested, &cancel));
    }

    #[test]
    fn captured_tail_is_clipped_to_remaining_recording_capacity() {
        let mut audio = vec![1.0, 2.0];
        let mut pending = vec![1.0, 2.0];
        append_audio(&mut audio, &mut pending, &[3.0, 4.0, 5.0], 4).unwrap();

        assert_eq!(audio, vec![1.0, 2.0, 3.0, 4.0]);
        assert_eq!(pending, audio);
    }
}
