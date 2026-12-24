#[cfg(target_os = "macos")]
pub fn metered() -> Option<bool> {
    unsafe extern "C" {
        fn maintenance_network_cost() -> i32;
    }
    // The bridge owns the monitor and callback; only a tri-state integer crosses the ABI.
    match unsafe { maintenance_network_cost() } {
        0 => Some(false),
        1 => Some(true),
        _ => None,
    }
}

#[cfg(windows)]
pub fn metered() -> Option<bool> {
    use windows::{
        Networking::Connectivity::{NetworkCostType, NetworkInformation},
        Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    };
    // Balance each successful initialization on this worker thread after dropping WinRT objects.
    unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.ok()?;
    let result = (|| {
        let cost = NetworkInformation::GetInternetConnectionProfile()
            .ok()?
            .GetConnectionCost()
            .ok()?;
        if cost.Roaming().unwrap_or(false)
            || cost.OverDataLimit().unwrap_or(false)
            || cost.BackgroundDataUsageRestricted().unwrap_or(false)
        {
            return Some(true);
        }
        match cost.NetworkCostType().ok()? {
            NetworkCostType::Fixed | NetworkCostType::Variable => Some(true),
            NetworkCostType::Unrestricted => Some(false),
            _ => None,
        }
    })();
    // SAFETY: initialization succeeded on this thread.
    unsafe { RoUninitialize() };
    result
}

#[cfg(target_os = "linux")]
pub fn metered() -> Option<bool> {
    use std::process::{Command, Stdio};
    let result = Command::new("/usr/bin/busctl")
        .env_clear()
        .args([
            "--system",
            "--timeout=1s",
            "--no-pager",
            "--auto-start=no",
            "get-property",
            "org.freedesktop.NetworkManager",
            "/org/freedesktop/NetworkManager",
            "org.freedesktop.NetworkManager",
            "Metered",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !result.status.success() {
        return None;
    }
    network_manager_cost(&result.stdout)
}

#[cfg(any(target_os = "linux", test))]
fn network_manager_cost(value: &[u8]) -> Option<bool> {
    match value.trim_ascii() {
        b"u 1" | b"u 3" => Some(true),
        b"u 2" | b"u 4" => Some(false),
        _ => None,
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
pub fn metered() -> Option<bool> {
    None
}

#[test]
fn network_manager_distinguishes_explicit_guessed_and_unknown_costs() {
    for (input, expected) in [
        ("u 1\n", Some(true)),
        ("u 2", Some(false)),
        ("u 3", Some(true)),
        ("u 4", Some(false)),
        ("u 0", None),
        ("u 10", None),
        ("", None),
    ] {
        assert_eq!(network_manager_cost(input.as_bytes()), expected);
    }
}
