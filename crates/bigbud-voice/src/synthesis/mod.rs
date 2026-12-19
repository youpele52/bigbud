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
mod pronunciation;
mod service;
mod text;

pub use service::run_stdio;
