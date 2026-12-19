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

pub(super) fn runtime_available() -> bool {
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(
            target_arch = "x86_64",
            any(target_os = "macos", target_os = "linux", target_os = "windows")
        )
    ))]
    {
        super::neural::runtime_available()
    }
    #[cfg(not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(
            target_arch = "x86_64",
            any(target_os = "macos", target_os = "linux", target_os = "windows")
        )
    )))]
    {
        false
    }
}

#[derive(Default)]
pub(super) struct Playback {
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(
            target_arch = "x86_64",
            any(target_os = "macos", target_os = "linux", target_os = "windows")
        )
    ))]
    neural: Option<super::neural::Model>,
}

impl Playback {
    pub(super) fn speak(
        &mut self,
        voice: Option<&str>,
        language: &str,
        text: &str,
        rate: f32,
    ) -> Result<(), String> {
        if let Some(id) = voice.and_then(|id| id.strip_prefix("neural:")) {
            #[cfg(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(
                    target_arch = "x86_64",
                    any(target_os = "macos", target_os = "linux", target_os = "windows")
                )
            ))]
            return super::neural::speak(&mut self.neural, id, text, rate)
                .map_err(|_| "Neural speech unavailable".to_owned());
            #[cfg(not(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(
                    target_arch = "x86_64",
                    any(target_os = "macos", target_os = "linux", target_os = "windows")
                )
            )))]
            {
                let _unsupported = id;
                return Err("Neural speech unavailable".to_owned());
            }
        }
        #[cfg(any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_arch = "x86_64",
                any(target_os = "macos", target_os = "linux", target_os = "windows")
            )
        ))]
        {
            self.neural = None;
        }
        let expanded;
        let text = if language
            .split(['-', '_'])
            .next()
            .is_some_and(|lang| lang.eq_ignore_ascii_case("en"))
        {
            expanded = super::pronunciation::expand(text);
            expanded.as_ref()
        } else {
            text
        };
        implementation::speak(voice, language, text, rate)
    }
}
