pub mod artifacts;
pub mod catalog;
pub mod recognition;
pub mod service;

mod audio;
mod cleanup;
mod protocol;

pub fn audio_backend() -> &'static str {
    cpal::default_host().id().name()
}
