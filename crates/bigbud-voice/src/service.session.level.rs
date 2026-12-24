use crate::audio::CaptureLevel;
use crate::service::lease::CancelOnDrop;
use crate::service::output::{Output, try_write_cancellable_event, write_event};
use serde_json::json;
use std::sync::OnceLock;
use transcribe_cpp::CancelToken;

pub(super) struct Meter {
    output: Output,
    id: String,
    level: OnceLock<CaptureLevel>,
    stopped: CancelToken,
}

impl Meter {
    pub(super) fn new(output: Output, id: String) -> Self {
        Self {
            output,
            id,
            level: OnceLock::new(),
            stopped: CancelToken::new(),
        }
    }

    pub(super) fn start(&self, level: CaptureLevel) -> CancelOnDrop {
        write_event(&self.output, json!({"type":"capture-ready","id":self.id}));
        self.level.get_or_init(|| level);
        CancelOnDrop(self.stopped.clone())
    }

    pub(super) fn stop(&self) {
        self.stopped.cancel();
    }

    pub(super) fn tick(&self) -> bool {
        if self.stopped.is_cancelled() {
            return false;
        }
        let Some(level) = self.level.get().and_then(CaptureLevel::take) else {
            return false;
        };
        try_write_cancellable_event(
            &self.output,
            json!({"type":"level","id":self.id,"level":level}),
            &self.stopped,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn levels_are_bounded_and_silence_is_distinct_from_no_samples() {
        let level = CaptureLevel::default();
        level.observe(&[]);
        assert_eq!(level.take(), None);
        level.observe(&[0.0, 0.0]);
        assert_eq!(level.take(), Some(0.0));
        level.observe(&[-1.0, 2.0]);
        assert_eq!(level.take(), Some(1.0));
        level.observe(&[-0.5, 0.5]);
        level.observe(&[0.2]);
        assert_eq!(level.take(), Some(0.5));
        assert_eq!(level.take(), None);
    }

    #[test]
    fn levels_are_available_before_inference_but_not_before_ready_or_after_stop() {
        for explicit_stop in [true, false] {
            let meter = Meter::new(Output::new(std::io::sink()), "session".to_owned());
            let level = CaptureLevel::default();
            level.observe(&[0.75]);
            assert!(!meter.tick());
            let guard = meter.start(level.clone());
            assert!(meter.tick());
            assert!(!meter.tick());
            if explicit_stop {
                meter.stop();
            } else {
                drop(guard);
            }
            level.observe(&[0.5]);
            assert!(!meter.tick());
        }
    }
}
