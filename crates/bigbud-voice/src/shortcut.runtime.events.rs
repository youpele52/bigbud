use global_hotkey::GlobalHotKeyEvent;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
    mpsc::{self, TrySendError},
};

const EVENT_CAPACITY: usize = 64;

pub(super) struct EventStream {
    pub receiver: mpsc::Receiver<GlobalHotKeyEvent>,
    pub overflowed: Arc<AtomicBool>,
}

pub(super) fn create() -> EventStream {
    let (sender, receiver) = mpsc::sync_channel(EVENT_CAPACITY);
    let overflowed = Arc::new(AtomicBool::new(false));
    let callback_overflow = Arc::clone(&overflowed);
    GlobalHotKeyEvent::set_event_handler(Some(move |event| {
        if let Err(TrySendError::Full(_) | TrySendError::Disconnected(_)) = sender.try_send(event) {
            callback_overflow.store(true, Ordering::Release);
        }
    }));
    EventStream {
        receiver,
        overflowed,
    }
}
