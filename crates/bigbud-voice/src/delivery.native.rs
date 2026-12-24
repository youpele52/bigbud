use super::{READY, Target};
use std::io::{self, Write};

unsafe extern "C" {
    fn voice_capture() -> i32;
    fn voice_watch() -> i32;
    fn voice_wait_input(ms: u32) -> i32;
    fn voice_check() -> i32;
    fn voice_stage(bytes: *const u8, length: usize) -> i32;
    fn voice_post() -> i32;
    fn voice_restore() -> i32;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn voice_wait_read(min_ms: u32, max_ms: u32) -> i32;
}

struct Native;
impl Target for Native {
    fn capture(&self) -> i32 {
        // SAFETY: the initialized platform helper calls run exactly once on its main thread.
        unsafe { voice_capture() }
    }
    fn watch(&self) -> i32 {
        // SAFETY: only called on the capture thread after successful initialization.
        unsafe { voice_watch() }
    }
    fn wait_input(&self, ms: u32) -> i32 {
        // SAFETY: the helper owns stdin and all timeouts are bounded by 250 ms.
        unsafe { voice_wait_input(ms) }
    }
    fn check(&self) -> i32 {
        // SAFETY: the captured target remains owned by the helper until run returns.
        unsafe { voice_check() }
    }
    fn stage(&self, text: &str) -> i32 {
        // SAFETY: the adapter copies these validated UTF-8 bytes synchronously and never retains the pointer.
        unsafe { voice_stage(text.as_ptr(), text.len()) }
    }
    fn post(&self) -> i32 {
        // SAFETY: called at most once after staging, on the same thread.
        unsafe { voice_post() }
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn settle(&self) -> bool {
        // SAFETY: pump the native main loop on its owning thread with the provider retained until restore.
        unsafe { voice_wait_read(500, 2000) == READY }
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    fn settle(&self) -> bool {
        std::thread::sleep(std::time::Duration::from_millis(500));
        true
    }
    fn restore(&self) -> bool {
        // SAFETY: the adapter supports rollback after both successful and partial staging.
        unsafe { voice_restore() == READY }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn voice_delivery_run() -> i32 {
    let mut output = io::stdout().lock();
    let status = super::run(&Native, io::stdin().lock(), &mut output);
    i32::from(
        writeln!(output, "{status}")
            .and_then(|()| output.flush())
            .is_err(),
    )
}
