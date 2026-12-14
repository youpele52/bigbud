pub mod artifacts;
pub mod catalog;
pub mod recognition;
pub mod service;
pub mod synthesis;

mod audio;
mod cleanup;
pub mod protocol;

pub mod shortcut;

pub fn audio_backend() -> &'static str {
    cpal::default_host().id().name()
}
