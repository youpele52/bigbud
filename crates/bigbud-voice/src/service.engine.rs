use crate::recognition::{LiveRecognition, RecognitionError, Recognizer, cache};
use std::path::PathBuf;
use transcribe_cpp::{
    Backend, CancelToken, ParakeetBufferedStreamOptions, RunOptions, StreamExtension, StreamOptions,
};

pub(super) enum Source {
    Local(PathBuf, &'static str, u64),
    #[cfg(target_os = "macos")]
    Apple,
}

pub(super) enum Engine {
    Local(Recognizer),
    #[cfg(target_os = "macos")]
    Apple,
}

impl Source {
    pub(super) fn resolve(
        service: &super::Service,
        root: &std::path::Path,
        id: &str,
    ) -> Result<Self, super::CommandError> {
        #[cfg(target_os = "macos")]
        if id == "apple-speech" {
            return Ok(Self::Apple);
        }
        let artifact = super::find_artifact(id)
            .filter(|a| a.id != "speech-detector")
            .ok_or(super::CommandError::UnknownModel)?;
        service
            .artifact_path(root, artifact)
            .map(|path| Self::Local(path, artifact.id, cache::generation()))
    }
    pub(super) fn language_hint(&self, language: &str) -> Option<String> {
        match self {
            Self::Local(_, id, _) => crate::catalog::discovery::language_hint(id, language),
            #[cfg(target_os = "macos")]
            Self::Apple => Some(language.to_owned()),
        }
    }
    pub(super) fn stream_config(&self, live: bool) -> (usize, StreamOptions) {
        let mut options = StreamOptions::default();
        if live && matches!(self, Self::Local(_, "parakeet-unified-english", _)) {
            // Preserve the model's 1040 ms stride; less lookahead avoids extra decoder passes.
            options.family = Some(StreamExtension::ParakeetBuffered(
                ParakeetBufferedStreamOptions {
                    left_ms: None,
                    chunk_ms: None,
                    right_ms: Some(560),
                },
            ));
            (crate::recognition::SAMPLE_RATE / 10, options)
        } else {
            (crate::recognition::SAMPLE_RATE / 2, options)
        }
    }

    pub(super) fn load_preferred(&self, cancel: &CancelToken) -> Result<Engine, RecognitionError> {
        match self.load(Backend::Auto) {
            Err(RecognitionError::Engine(_)) if !cancel.is_cancelled() => self.load(Backend::Cpu),
            other => other,
        }
    }
    pub(super) fn load(&self, backend: Backend) -> Result<Engine, RecognitionError> {
        match self {
            Self::Local(path, id, epoch) if backend == Backend::Auto => {
                cache::load(path, id, *epoch)
                    .and_then(Recognizer::from_model)
                    .map(Engine::Local)
            }
            Self::Local(path, id, _) => {
                Recognizer::load_expected(path, backend, Some(id)).map(Engine::Local)
            }
            #[cfg(target_os = "macos")]
            Self::Apple => Ok(Engine::Apple),
        }
    }
}

impl Engine {
    pub(super) fn preview(
        &mut self,
        options: &RunOptions,
        stream: &StreamOptions,
        cancel: &CancelToken,
    ) -> Option<LiveRecognition<'_>> {
        match self {
            Self::Local(engine) if engine.streaming => engine.start(options, stream, cancel).ok(),
            _ => None,
        }
    }
    pub(super) fn batch_with_recovery(
        mut self,
        source: &Source,
        pcm: &[f32],
        options: &RunOptions,
        cancel: &CancelToken,
        detector: &mut crate::recognition::Detector,
    ) -> Result<String, RecognitionError> {
        let result = self.batch(pcm, options, cancel, detector);
        if matches!(&self, Self::Local(engine) if !engine.backend.to_ascii_lowercase().starts_with("cpu"))
            && matches!(result, Err(RecognitionError::Engine(_)))
            && !cancel.is_cancelled()
        {
            drop(self);
            crate::recognition::cache::release();
            return source
                .load(Backend::Cpu)?
                .batch(pcm, options, cancel, detector);
        }
        result
    }
    fn batch(
        &mut self,
        pcm: &[f32],
        options: &RunOptions,
        cancel: &CancelToken,
        detector: &mut crate::recognition::Detector,
    ) -> Result<String, RecognitionError> {
        match self {
            Self::Local(engine) => engine.batch(pcm, options, cancel, detector),
            #[cfg(target_os = "macos")]
            Self::Apple => apple(
                pcm,
                options
                    .language
                    .as_deref()
                    .ok_or(RecognitionError::Incompatible)?,
                cancel,
            )
            .map_err(|_| RecognitionError::Incompatible),
        }
    }
}

#[cfg(target_os = "macos")]
fn apple(pcm: &[f32], language: &str, cancel: &CancelToken) -> std::io::Result<String> {
    use std::io::{Error, Read, Write};
    use std::process::{Command, Stdio};
    use std::thread;
    use std::time::{Duration, Instant};
    let binary = std::env::current_exe()?.with_file_name("bigbud-voice-speech");
    let mut child = Command::new(binary)
        .args(["transcribe", language])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    thread::scope(|scope| {
        let mut writer = child
            .stdin
            .take()
            .ok_or_else(|| Error::other("Missing speech input"))?;
        let reader = child
            .stdout
            .take()
            .ok_or_else(|| Error::other("Missing speech output"))?;
        let send = scope.spawn(move || {
            for chunk in pcm.chunks(8192) {
                let bytes: Vec<_> = chunk
                    .iter()
                    .flat_map(|x| ((x.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes())
                    .collect();
                writer.write_all(&bytes)?;
            }
            Ok::<_, Error>(())
        });
        let receive = scope.spawn(move || {
            let mut text = String::new();
            reader.take(131073).read_to_string(&mut text)?;
            if text.len() > 131072 {
                return Err(Error::other("Speech output exceeded limit"));
            }
            Ok(text)
        });
        let start = Instant::now();
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) if !cancel.is_cancelled() && start.elapsed() < Duration::from_secs(45) => {
                    thread::sleep(Duration::from_millis(20))
                }
                _ => {
                    let _kill = child.kill();
                    let _wait = child.wait();
                    return Err(Error::other("Apple Speech stopped"));
                }
            }
        };
        send.join()
            .map_err(|_| Error::other("Speech input failed"))??;
        if !status.success() {
            return Err(Error::other("Apple Speech unavailable"));
        }
        receive
            .join()
            .map_err(|_| Error::other("Speech output failed"))?
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shorter_lookahead_only_for_live_unified_english() {
        let model = Source::Local(PathBuf::new(), "parakeet-unified-english", 0);
        let (samples, stream) = model.stream_config(true);
        assert_eq!(samples, 1600);
        assert!(matches!(
            stream.family,
            Some(StreamExtension::ParakeetBuffered(
                ParakeetBufferedStreamOptions {
                    left_ms: None,
                    chunk_ms: None,
                    right_ms: Some(560),
                    ..
                }
            ))
        ));
        let other = Source::Local(PathBuf::new(), "tok234-mini", 0);
        for (samples, options) in [other.stream_config(true), model.stream_config(false)] {
            assert_eq!(samples, 8000);
            assert!(options.family.is_none());
        }
    }
}
