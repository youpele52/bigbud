#[cfg(target_os = "macos")]
#[path = "../src/shortcut.backend.carbon.rs"]
mod carbon;

#[cfg(target_os = "macos")]
fn main() {
    use std::ffi::c_void;
    use std::ptr::null_mut;
    use std::sync::atomic::{AtomicU32, Ordering};

    type Handle = *mut c_void;
    type Callback = unsafe extern "C" fn(Handle, Handle, Handle) -> i32;
    #[link(name = "Carbon", kind = "framework")]
    unsafe extern "C" {
        fn GetApplicationEventTarget() -> Handle;
        fn InstallEventHandler(
            target: Handle,
            callback: Callback,
            count: usize,
            types: *const [u32; 2],
            context: Handle,
            handler: *mut Handle,
        ) -> i32;
        fn RemoveEventHandler(handler: Handle) -> i32;
        fn CreateEvent(
            allocator: Handle,
            class: u32,
            kind: u32,
            time: f64,
            flags: u32,
            event: *mut Handle,
        ) -> i32;
        fn GetMainEventQueue() -> Handle;
        fn GetEventKind(event: Handle) -> u32;
        fn PostEventToQueue(queue: Handle, event: Handle, priority: i16) -> i32;
        fn ReleaseEvent(event: Handle);
    }
    static SEEN: AtomicU32 = AtomicU32::new(0);
    unsafe extern "C" fn receive(_: Handle, event: Handle, _: Handle) -> i32 {
        // SAFETY: Carbon lends this event to the callback until it returns.
        let kind = unsafe { GetEventKind(event) };
        SEEN.store(SEEN.load(Ordering::Relaxed) * 10 + kind, Ordering::Relaxed);
        0
    }
    let keyboard = u32::from_be_bytes(*b"keyb");
    let types = [[keyboard, 5], [keyboard, 6]];
    let mut handler = null_mut();
    // SAFETY: This isolated main thread owns the handler and posts only to its own Carbon queue.
    unsafe {
        assert_eq!(
            InstallEventHandler(
                GetApplicationEventTarget(),
                receive,
                types.len(),
                types.as_ptr(),
                null_mut(),
                &mut handler
            ),
            0
        );
        for kind in [5, 6] {
            let mut event = null_mut();
            assert_eq!(
                CreateEvent(null_mut(), keyboard, kind, 0., 0, &mut event),
                0
            );
            let status = PostEventToQueue(GetMainEventQueue(), event, 0);
            ReleaseEvent(event);
            assert_eq!(status, 0);
        }
    }
    carbon::pump_main_run_loop();
    // SAFETY: Installation succeeded and the handler is removed exactly once.
    assert_eq!(unsafe { RemoveEventHandler(handler) }, 0);
    assert_eq!(
        SEEN.load(Ordering::Relaxed),
        56,
        "expected press then release"
    );
}

#[cfg(not(target_os = "macos"))]
fn main() {}
