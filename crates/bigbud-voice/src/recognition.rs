#[path = "recognition.batch.rs"]
mod batch;
#[path = "recognition.cache.rs"]
pub(crate) mod cache;
use std::path::Path;
use transcribe_cpp::{
    Backend, CancelToken, Model, ModelOptions, RunOptions, Session, StreamOptions, StreamText,
    VadSession,
};

pub const SAMPLE_RATE: usize = 16_000;
pub const MAX_SAMPLES: usize = SAMPLE_RATE * 300;

#[derive(Debug, thiserror::Error)]
pub enum RecognitionError {
    #[error("Invalid mono 16 kHz audio buffer")]
    InvalidAudio,
    #[error("Native inference failed")]
    Engine(#[from] transcribe_cpp::Error),
    #[error("This model cannot stream")]
    NotStreaming,
    #[error(transparent)]
    Verification(#[from] crate::catalog::VerificationError),
    #[error("Incompatible model for this runtime or operation")]
    Incompatible,
}

fn load_verified(
    path: &Path,
    backend: Backend,
    detector: bool,
    expected: Option<&str>,
) -> Result<Model, RecognitionError> {
    let stamp = cache::identity(path).ok_or(RecognitionError::Incompatible)?;
    let warm = !detector && backend == Backend::Auto && expected.is_some();
    if warm
        && let Some(id) = expected
        && let Some(model) = cache::get(&stamp, id)
    {
        return Ok(model);
    }
    let entry = crate::catalog::verify(path)?;
    if cache::identity(path).as_ref() != Some(&stamp) {
        return Err(RecognitionError::Incompatible);
    }
    if expected.is_some_and(|id| entry.id != id) {
        return Err(RecognitionError::Incompatible);
    }
    if (entry.architecture == "silero_vad") != detector {
        return Err(RecognitionError::Incompatible);
    }
    let model = Model::load_with(
        path,
        &ModelOptions {
            backend,
            ..Default::default()
        },
    )?;
    if model.arch() != entry.architecture || model.variant() != entry.variant {
        return Err(RecognitionError::Incompatible);
    }
    if cache::identity(path).as_ref() != Some(&stamp) {
        return Err(RecognitionError::Incompatible);
    }
    if warm {
        cache::retain(stamp, entry.id, &model);
    }
    Ok(model)
}

fn validate(pcm: &[f32]) -> Result<(), RecognitionError> {
    if pcm.is_empty() || pcm.len() > MAX_SAMPLES || pcm.iter().any(|sample| !sample.is_finite()) {
        return Err(RecognitionError::InvalidAudio);
    }
    Ok(())
}

pub struct Detector(VadSession);

impl Detector {
    pub fn load(path: &Path) -> Result<Self, RecognitionError> {
        let model = load_verified(path, Backend::Cpu, true, Some("speech-detector"))?;
        Ok(Self(model.vad_session()?))
    }

    pub fn has_speech(&mut self, pcm: &[f32]) -> Result<bool, RecognitionError> {
        validate(pcm)?;
        Ok(!self.0.run(pcm, &Default::default())?.segments.is_empty())
    }
}

pub struct Recognizer {
    session: Session,
    variant: String,
    pub backend: String,
    pub streaming: bool,
}

impl Recognizer {
    pub fn load(path: &Path, backend: Backend) -> Result<Self, RecognitionError> {
        Self::load_expected(path, backend, None)
    }

    pub(crate) fn load_expected(
        path: &Path,
        backend: Backend,
        expected: Option<&str>,
    ) -> Result<Self, RecognitionError> {
        let model = load_verified(path, backend, false, expected)?;
        Ok(Self {
            session: model.session()?,
            variant: model.variant(),
            backend: model.backend(),
            streaming: model.capabilities()?.supports_streaming,
        })
    }

    pub fn batch(
        &mut self,
        pcm: &[f32],
        options: &RunOptions,
        cancel: &CancelToken,
        detector: &mut Detector,
    ) -> Result<String, RecognitionError> {
        validate(pcm)?;
        self.session.set_cancel_token(cancel);
        batch::run(
            &mut self.session,
            pcm,
            options,
            cancel,
            &self.variant,
            detector,
        )
    }

    pub fn start(
        &mut self,
        options: &RunOptions,
        stream: &StreamOptions,
        cancel: &CancelToken,
    ) -> Result<LiveRecognition<'_>, RecognitionError> {
        if !self.streaming {
            return Err(RecognitionError::NotStreaming);
        }
        self.session.set_cancel_token(cancel);
        let mut recognition = LiveRecognition {
            inner: self.session.stream(options, stream)?,
            samples: 0,
            pad_mini: self.variant == "tok234-mini",
        };
        if recognition.pad_mini {
            recognition
                .inner
                .feed(&[0.0; batch::TOK234_LEADING_SAMPLES])?;
        }
        Ok(recognition)
    }
}

pub struct LiveRecognition<'a> {
    inner: transcribe_cpp::Stream<'a>,
    samples: usize,
    pad_mini: bool,
}

impl LiveRecognition<'_> {
    pub fn feed(&mut self, pcm: &[f32]) -> Result<Option<StreamText>, RecognitionError> {
        validate(pcm)?;
        if pcm.len() > MAX_SAMPLES - self.samples {
            return Err(RecognitionError::InvalidAudio);
        }
        let update = self.inner.feed(pcm)?;
        self.samples += pcm.len();
        Ok((update.committed_changed || update.tentative_changed).then(|| self.inner.text()))
    }

    pub fn finish(mut self) -> Result<String, RecognitionError> {
        if self.samples == 0 {
            return Err(RecognitionError::InvalidAudio);
        }
        if self.pad_mini {
            self.inner.feed(&[0.0; batch::TOK234_TRAILING_SAMPLES])?;
        }
        self.inner.finalize()?;
        Ok(self.inner.text().full)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_buffers_before_native_inference() {
        assert!(validate(&[]).is_err());
        assert!(validate(&[f32::NAN]).is_err());
        assert!(validate(&[f32::INFINITY]).is_err());
        assert!(validate(&vec![0.0; MAX_SAMPLES + 1]).is_err());
        assert!(validate(&[0.0, -1.0, 1.0]).is_ok());
    }
}
