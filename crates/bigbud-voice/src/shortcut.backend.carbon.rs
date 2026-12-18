use std::ffi::c_void;

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRunLoopRunInMode(mode: *const c_void, seconds: f64, return_after_source: bool) -> i32;
    static kCFRunLoopDefaultMode: *const c_void;
}

#[repr(C)]
struct EventTypeSpec {
    class: u32,
    kind: u32,
}

const KEYBOARD: u32 = u32::from_be_bytes(*b"keyb");
const HOTKEY_EVENTS: [EventTypeSpec; 2] = [
    EventTypeSpec {
        class: KEYBOARD,
        kind: 5,
    }, // kEventHotKeyPressed
    EventTypeSpec {
        class: KEYBOARD,
        kind: 6,
    }, // kEventHotKeyReleased
];

#[link(name = "Carbon", kind = "framework")]
unsafe extern "C" {
    fn ReceiveNextEvent(
        count: usize,
        types: *const EventTypeSpec,
        timeout: f64,
        pull: u8,
        event: *mut *mut c_void,
    ) -> i32;
    fn GetApplicationEventTarget() -> *mut c_void;
    fn SendEventToEventTarget(event: *mut c_void, target: *mut c_void) -> i32;
    fn ReleaseEvent(event: *mut c_void);
}

pub(super) fn pump_main_run_loop() {
    // SAFETY: the shortcut process runs this bounded slice on its main thread.
    let _ = unsafe { CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.01, true) };

    // Unlike a GUI app, this worker has no AppKit loop dispatching Carbon's queued hotkeys.
    for _ in 0..32 {
        let mut event = std::ptr::null_mut();
        // SAFETY: the fixed filter covers only hotkey events, and the output pointer is writable.
        let status = unsafe {
            ReceiveNextEvent(
                HOTKEY_EVENTS.len(),
                HOTKEY_EVENTS.as_ptr(),
                0.0,
                1,
                &mut event,
            )
        };
        if status != 0 || event.is_null() {
            break;
        }
        // SAFETY: pulling transfers one reference. The global-hotkey handler uses the application target synchronously.
        unsafe {
            let target = GetApplicationEventTarget();
            if !target.is_null() {
                let _ = SendEventToEventTarget(event, target);
            }
            ReleaseEvent(event);
        }
    }
}
