pub mod artifacts;
pub mod catalog;
#[cfg(feature = "onnx")]
pub mod onnx;
pub mod packages;
pub mod recognition;
pub mod service;
pub mod synthesis;
#[cfg(any(feature = "onnx", test))]
mod transducer;

mod audio;
mod cleanup;
pub mod protocol;

pub mod shortcut;

pub fn audio_backend() -> &'static str {
    cpal::default_host().id().name()
}
