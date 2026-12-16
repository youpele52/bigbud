use crate::packages::{Package, Profile};
use crate::recognition::{MAX_SAMPLES, RecognitionError as Error, SAMPLE_RATE, cache};
use crate::transducer::{Phrases, normalize};
use sherpa_onnx::{
    OfflineRecognizer, OfflineRecognizerConfig, OnlineRecognizer, OnlineRecognizerConfig,
    OnlineStream,
};
use std::path::Path;
use transcribe_cpp::CancelToken;

pub enum Decoder {
    Streaming(OnlineRecognizer),
    Windowed(OfflineRecognizer),
}

impl Decoder {
    pub fn load(package: &Package, dir: &Path) -> Result<Self, Error> {
        if sherpa_onnx::version() != "2.0.4" {
            return Err(Error::Incompatible);
        }
        let stamps = || {
            package
                .files
                .iter()
                .map(|pin| {
                    let path = dir
                        .join(pin.role.filename())
                        .canonicalize()
                        .map_err(|_| Error::Incompatible)?;
                    cache::identity(&path).ok_or(Error::Incompatible)
                })
                .collect::<Result<Vec<_>, _>>()
        };
        let original = stamps()?;
        package.verify(dir).map_err(|_| Error::Incompatible)?;
        if stamps()? != original {
            return Err(Error::Incompatible);
        }
        let filename = |name: &str| {
            dir.join(name)
                .canonicalize()
                .ok()
                .and_then(|path| path.to_str().map(str::to_owned))
                .ok_or(Error::Incompatible)
        };
        let encoder = Some(filename("encoder.onnx")?);
        let decoder = Some(filename("decoder.onnx")?);
        let joiner = Some(filename("joiner.onnx")?);
        let tokens = Some(filename("tokens.txt")?);
        let model = match package.profile {
            Profile::Online => {
                let mut config = OnlineRecognizerConfig::default();
                config.model_config.transducer.encoder = encoder;
                config.model_config.transducer.decoder = decoder;
                config.model_config.transducer.joiner = joiner;
                config.model_config.tokens = tokens;
                config.model_config.num_threads = 2;
                config.enable_endpoint = false;
                config.decoding_method = Some("greedy_search".into());
                OnlineRecognizer::create(&config).map(Self::Streaming)
            }
            Profile::Windowed => {
                let mut config = OfflineRecognizerConfig::default();
                config.model_config.transducer.encoder = encoder;
                config.model_config.transducer.decoder = decoder;
                config.model_config.transducer.joiner = joiner;
                config.model_config.tokens = tokens;
                config.model_config.model_type = Some("nemo_transducer".into());
                config.model_config.num_threads = 4;
                config.decoding_method = Some("greedy_search".into());
                config.max_active_paths = 1;
                OfflineRecognizer::create(&config).map(Self::Windowed)
            }
        }
        .ok_or(Error::Incompatible)?;
        if stamps()? != original {
            return Err(Error::Incompatible);
        }
        Ok(model)
    }

    pub fn start(&self, cancel: &CancelToken, preview: bool) -> DecodeStream<'_> {
        let state = match self {
            Self::Streaming(model) => {
                let stream = model.create_stream();
                stream.accept_waveform(SAMPLE_RATE as i32, &[0.; 2560]);
                State::Online(model, stream)
            }
            Self::Windowed(model) => State::Offline(model, Phrases::default()),
        };
        DecodeStream {
            state,
            cancel: cancel.clone(),
            preview,
            samples: 0,
        }
    }
}

enum State<'a> {
    Online(&'a OnlineRecognizer, OnlineStream),
    Offline(&'a OfflineRecognizer, Phrases),
}

pub struct DecodeStream<'a> {
    state: State<'a>,
    cancel: CancelToken,
    preview: bool,
    samples: usize,
}

fn offline(model: &OfflineRecognizer, pcm: &[f32], cancel: &CancelToken) -> Result<String, Error> {
    if cancel.is_cancelled() {
        return Err(Error::Incompatible);
    }
    let stream = model.create_stream();
    stream.accept_waveform(SAMPLE_RATE as i32, pcm);
    model.decode(&stream);
    if cancel.is_cancelled() {
        return Err(Error::Incompatible);
    }
    stream
        .get_result()
        .map(|r| normalize(&r.text))
        .ok_or(Error::Incompatible)
}

fn drain(
    model: &OnlineRecognizer,
    stream: &OnlineStream,
    cancel: &CancelToken,
) -> Result<bool, Error> {
    let mut changed = false;
    while model.is_ready(stream) {
        if cancel.is_cancelled() {
            return Err(Error::Incompatible);
        }
        model.decode(stream);
        changed = true;
    }
    Ok(changed)
}

impl DecodeStream<'_> {
    pub fn feed(&mut self, pcm: &[f32]) -> Result<Option<(String, String)>, Error> {
        if self.cancel.is_cancelled()
            || pcm.is_empty()
            || pcm.len() > MAX_SAMPLES - self.samples
            || pcm.iter().any(|v| !v.is_finite())
        {
            return Err(Error::InvalidAudio);
        }
        self.samples += pcm.len();
        match &mut self.state {
            State::Online(model, stream) => {
                stream.accept_waveform(SAMPLE_RATE as i32, pcm);
                if drain(model, stream, &self.cancel)? && self.preview {
                    return Ok(model
                        .get_result(stream)
                        .map(|result| (String::new(), normalize(&result.text))));
                }
                Ok(None)
            }
            State::Offline(model, phrases) => {
                phrases.feed(pcm, self.preview, |part| offline(model, part, &self.cancel))
            }
        }
    }
    pub fn finish(self) -> Result<String, Error> {
        if self.samples == 0 || self.cancel.is_cancelled() {
            return Err(Error::InvalidAudio);
        }
        match self.state {
            State::Online(model, stream) => {
                stream.accept_waveform(SAMPLE_RATE as i32, &[0.; 24000]);
                stream.input_finished();
                drain(model, &stream, &self.cancel)?;
                model
                    .get_result(&stream)
                    .map(|result| normalize(&result.text))
                    .ok_or(Error::Incompatible)
            }
            State::Offline(model, phrases) => {
                phrases.finish(|part| offline(model, part, &self.cancel))
            }
        }
    }
}
