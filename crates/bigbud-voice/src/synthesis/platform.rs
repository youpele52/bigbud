#[cfg(target_os = "macos")]
#[path = "platform.macos.rs"]
mod implementation;
#[cfg(target_os = "windows")]
#[path = "platform.windows.rs"]
mod implementation;
#[cfg(target_os = "linux")]
#[path = "platform.linux.rs"]
mod implementation;
#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
#[path = "platform.unsupported.rs"]
mod implementation;

pub(super) fn voices() -> Vec<serde_json::Value> {
    implementation::voices()
}

pub(super) fn speak(
    voice: Option<&str>,
    language: &str,
    text: &str,
    rate: f32,
) -> Result<(), String> {
    implementation::speak(voice, language, text, rate)
}
