#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(
        target_arch = "x86_64",
        any(target_os = "macos", target_os = "linux", target_os = "windows")
    )
))]
mod neural;
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(
        target_arch = "x86_64",
        any(target_os = "macos", target_os = "linux", target_os = "windows")
    )
))]
mod pack;
mod platform;
// The English dictionary only feeds the neural voice, which has no build for these targets.
#[cfg_attr(
    not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(
            target_arch = "x86_64",
            any(target_os = "macos", target_os = "linux", target_os = "windows")
        )
    )),
    expect(dead_code, reason = "used by the neural voice only")
)]
mod pronunciation;
mod service;
mod text;

pub use service::run_stdio;
