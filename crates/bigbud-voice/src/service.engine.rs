use crate::recognition::{LiveRecognition, RecognitionError, Recognizer};
use std::path::PathBuf;
use transcribe_cpp::{Backend, CancelToken, RunOptions, StreamOptions};

pub(super) enum Source {
    Local(PathBuf, &'static str),
    #[cfg(feature = "onnx")]
    Package(&'static crate::packages::Package, PathBuf),
    #[cfg(target_os = "macos")]
    Apple,
}

pub(super) enum Preview<'a> {
    Local(LiveRecognition<'a>),
    #[cfg(feature = "onnx")]
    Package(crate::onnx::DecodeStream<'a>),
}

impl Preview<'_> {
    pub(super) fn feed(
        &mut self,
        pcm: &[f32],
    ) -> Result<Option<(String, String)>, RecognitionError> {
        match self {
            Self::Local(stream) => Ok(stream.feed(pcm)?.map(|s| (s.committed, s.tentative))),
            #[cfg(feature = "onnx")]
            Self::Package(stream) => stream.feed(pcm),
        }
    }
    pub(super) fn finish(self) -> Result<String, RecognitionError> {
        match self {
            Self::Local(stream) => stream.finish(),
            #[cfg(feature = "onnx")]
            Self::Package(stream) => stream.finish(),
        }
    }
}

pub(super) enum Engine {
    Local(Recognizer),
    #[cfg(feature = "onnx")]
    Package(crate::onnx::Decoder),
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
        #[cfg(feature = "onnx")]
        if let Some((package, dir)) = service.state.packs.source(id) {
            return Ok(Self::Package(package, dir));
        }
        let artifact = super::find_artifact(id)
            .filter(|a| !a.is_detector())
            .ok_or(super::CommandError::UnknownModel)?;
        service
            .artifact_path(root, artifact)
            .map(|path| Self::Local(path, artifact.id))
    }
    pub(super) fn language_hint(&self, language: &str) -> Option<String> {
        match self {
            Self::Local(_, id) => crate::catalog::discovery::language_hint(id, language),
            #[cfg(feature = "onnx")]
            Self::Package(..) => None,
            #[cfg(target_os = "macos")]
            Self::Apple => Some(language.to_owned()),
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
            #[cfg(feature = "onnx")]
            Self::Package(package, dir) => {
                crate::onnx::Decoder::load(package, dir).map(Engine::Package)
            }
            Self::Local(path, id) => {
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
        cancel: &CancelToken,
        enabled: bool,
    ) -> Option<Preview<'_>> {
        match self {
            #[cfg(feature = "onnx")]
            Self::Package(engine) => Some(Preview::Package(engine.start(cancel, enabled))),
            Self::Local(engine) if enabled && engine.streaming => engine
                .start(options, &StreamOptions::default(), cancel)
                .ok()
                .map(Preview::Local),
            _ => None,
        }
    }
    pub(super) fn batch_with_recovery(
        mut self,
        source: &Source,
        pcm: &[f32],
        options: &RunOptions,
        cancel: &CancelToken,
    ) -> Result<String, RecognitionError> {
        let result = self.batch(pcm, options, cancel);
        if matches!(&self, Self::Local(engine) if !engine.backend.to_ascii_lowercase().starts_with("cpu"))
            && matches!(result, Err(RecognitionError::Engine(_)))
            && !cancel.is_cancelled()
        {
            drop(self);
            crate::recognition::cache::release();
            return source.load(Backend::Cpu)?.batch(pcm, options, cancel);
        }
        result
    }
    fn batch(
        &mut self,
        pcm: &[f32],
        options: &RunOptions,
        cancel: &CancelToken,
    ) -> Result<String, RecognitionError> {
        match self {
            Self::Local(engine) => engine.batch(pcm, options, cancel),
            #[cfg(feature = "onnx")]
            Self::Package(engine) => {
                let mut stream = engine.start(cancel, false);
                for chunk in pcm.chunks(crate::recognition::SAMPLE_RATE / 2) {
                    let _preview = stream.feed(chunk)?;
                }
                stream.finish()
            }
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
