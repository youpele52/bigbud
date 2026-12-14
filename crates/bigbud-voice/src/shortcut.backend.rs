use crate::shortcut::protocol::Binding;
use global_hotkey::GlobalHotKeyManager;

pub(super) fn environment_supported() -> Result<(), &'static str> {
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("WAYLAND_DISPLAY").is_some()
            || std::env::var("XDG_SESSION_TYPE").is_ok_and(|session| session == "wayland")
        {
            return Err("unsupported");
        }
        if std::env::var_os("DISPLAY").is_none() {
            return Err("unavailable");
        }
        return Ok(());
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        Ok(())
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        Err("unsupported")
    }
}

pub(super) fn manager() -> Result<GlobalHotKeyManager, &'static str> {
    environment_supported()?;
    GlobalHotKeyManager::new().map_err(|_| "unavailable")
}

pub(super) fn supports_hold(binding: &Binding) -> bool {
    physical_key_code(&binding.key).is_some()
        && cfg!(any(target_os = "macos", target_os = "windows"))
}

pub(super) fn key_is_down(binding: &Binding) -> Option<bool> {
    let code = physical_key_code(&binding.key)?;
    #[cfg(target_os = "macos")]
    {
        macos::key_is_down(code)
    }
    #[cfg(target_os = "windows")]
    {
        windows::key_is_down(code)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = code;
        None
    }
}

fn physical_key_code(key: &str) -> Option<u16> {
    #[cfg(target_os = "macos")]
    {
        mac_key_code(key)
    }
    #[cfg(target_os = "windows")]
    {
        windows_key_code(key)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = key;
        None
    }
}

#[cfg(target_os = "macos")]
fn mac_key_code(key: &str) -> Option<u16> {
    Some(match key {
        "A" => 0x00,
        "S" => 0x01,
        "D" => 0x02,
        "F" => 0x03,
        "H" => 0x04,
        "G" => 0x05,
        "Z" => 0x06,
        "X" => 0x07,
        "C" => 0x08,
        "V" => 0x09,
        "B" => 0x0b,
        "Q" => 0x0c,
        "W" => 0x0d,
        "E" => 0x0e,
        "R" => 0x0f,
        "Y" => 0x10,
        "T" => 0x11,
        "1" => 0x12,
        "2" => 0x13,
        "3" => 0x14,
        "4" => 0x15,
        "6" => 0x16,
        "5" => 0x17,
        "9" => 0x19,
        "7" => 0x1a,
        "8" => 0x1c,
        "0" => 0x1d,
        "O" => 0x1f,
        "U" => 0x20,
        "I" => 0x22,
        "P" => 0x23,
        "L" => 0x25,
        "J" => 0x26,
        "K" => 0x28,
        "N" => 0x2d,
        "M" => 0x2e,
        "Space" => 0x31,
        "F1" => 0x7a,
        "F2" => 0x78,
        "F3" => 0x63,
        "F4" => 0x76,
        "F5" => 0x60,
        "F6" => 0x61,
        "F7" => 0x62,
        "F8" => 0x64,
        "F9" => 0x65,
        "F10" => 0x6d,
        "F11" => 0x67,
        "F12" => 0x6f,
        "F13" => 0x69,
        "F14" => 0x6b,
        "F15" => 0x71,
        "F16" => 0x6a,
        "F17" => 0x40,
        "F18" => 0x4f,
        "F19" => 0x50,
        "F20" => 0x5a,
        _ => return None,
    })
}

#[cfg(target_os = "windows")]
fn windows_key_code(key: &str) -> Option<u16> {
    if key == "Space" {
        return Some(0x20);
    }
    if key.len() == 1 {
        let byte = key.as_bytes().first().copied()?;
        return match byte {
            b'A'..=b'Z' | b'0'..=b'9' => Some(u16::from(byte)),
            _ => None,
        };
    }
    let function = key.strip_prefix('F')?.parse::<u16>().ok()?;
    (1..=24).contains(&function).then_some(0x70 + function - 1)
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn CGEventSourceKeyState(state_id: i32, key_code: u16) -> bool;
    }

    pub(super) fn key_is_down(key_code: u16) -> Option<bool> {
        // SAFETY: CoreGraphics accepts the documented combined-session and HID state IDs plus
        // the one validated virtual key code; both states must report down to renew a hold.
        let session_down = unsafe { CGEventSourceKeyState(0, key_code) };
        let hid_down = unsafe { CGEventSourceKeyState(1, key_code) };
        Some(session_down && hid_down)
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRunLoopRunInMode(mode: *const c_void, seconds: f64, return_after_source: bool) -> i32;
        static kCFRunLoopDefaultMode: *const c_void;
    }

    pub(super) fn pump_main_run_loop() {
        // SAFETY: called only on the process main thread with a bounded 10ms run-loop slice.
        let _ = unsafe { CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.01, true) };
    }
}

#[cfg(target_os = "windows")]
mod windows {
    use std::ffi::c_void;

    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct Message {
        window: *mut c_void,
        id: u32,
        w_param: usize,
        l_param: isize,
        time: u32,
        point: Point,
        private: u32,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetAsyncKeyState(key: i32) -> i16;
        fn PeekMessageW(
            message: *mut Message,
            window: *mut c_void,
            min: u32,
            max: u32,
            remove: u32,
        ) -> i32;
        fn TranslateMessage(message: *const Message) -> i32;
        fn DispatchMessageW(message: *const Message) -> isize;
    }

    pub(super) fn key_is_down(key_code: u16) -> Option<bool> {
        // SAFETY: GetAsyncKeyState is queried for the one validated virtual key code.
        Some(unsafe { GetAsyncKeyState(i32::from(key_code)) } < 0)
    }

    pub(super) fn pump_messages() {
        let mut message = Message {
            window: std::ptr::null_mut(),
            id: 0,
            w_param: 0,
            l_param: 0,
            time: 0,
            point: Point { x: 0, y: 0 },
            private: 0,
        };
        for _ in 0..32 {
            // SAFETY: The message structure matches Win32 MSG layout, and this removes only
            // messages delivered to the helper's thread-owned global-hotkey window.
            let available = unsafe { PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, 1) };
            if available == 0 {
                break;
            }
            // SAFETY: The MSG was initialized by PeekMessageW and remains valid for dispatch.
            unsafe {
                let _translated = TranslateMessage(&message);
                let _dispatched = DispatchMessageW(&message);
            }
        }
    }
}

pub(super) fn pump_platform_loop() {
    #[cfg(target_os = "macos")]
    macos::pump_main_run_loop();
    #[cfg(target_os = "windows")]
    windows::pump_messages();
}

pub(super) fn matches_event(event_id: u32, hotkey: &global_hotkey::hotkey::HotKey) -> bool {
    event_id == hotkey.id()
}
