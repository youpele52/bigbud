use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Sample, SampleFormat, SizedSample, Stream, StreamConfig};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};

const AUDIO_QUEUE_CHUNKS: usize = 4096;
const MAX_CALLBACK_SAMPLES: usize = 32_768;

#[derive(Clone, Default)]
pub(crate) struct CaptureLevel(Arc<AtomicU32>);

impl CaptureLevel {
    pub(crate) fn observe(&self, samples: &[f32]) {
        if samples.is_empty() {
            return;
        }
        let power =
            samples.iter().map(|sample| sample * sample).sum::<f32>() / samples.len() as f32;
        if power.is_finite() {
            // Nonnegative float bits sort as integers. Reserve zero for no new audio.
            self.0
                .fetch_max(power.min(1.0).to_bits() + 1, Ordering::Relaxed);
        }
    }

    pub(crate) fn take(&self) -> Option<f32> {
        self.0
            .swap(0, Ordering::Relaxed)
            .checked_sub(1)
            .map(|bits| f32::from_bits(bits).sqrt())
    }
}

pub struct Capture {
    pub stream: Stream,
    pub level: CaptureLevel,
    pub chunks: Receiver<Vec<f32>>,
    pub overflowed: Arc<AtomicBool>,
    pub failed: Arc<AtomicBool>,
    pub channels: usize,
    pub sample_rate: u32,
}

#[derive(Debug, thiserror::Error)]
pub enum AudioError {
    #[error("no microphone input device is available")]
    NoDevice,
    #[error("the selected microphone is not available")]
    DeviceNotFound,
    #[error("the selected microphone is ambiguous")]
    AmbiguousDevice,
    #[error("the microphone configuration is unsupported")]
    UnsupportedFormat,
    #[error("could not start microphone capture")]
    Backend,
}

pub fn input_devices() -> Result<Vec<String>, AudioError> {
    let host = cpal::default_host();
    let devices = host.input_devices().map_err(|_| AudioError::Backend)?;
    Ok(devices.map(|device| device.to_string()).collect())
}

pub fn start(device_name: Option<&str>) -> Result<Capture, AudioError> {
    let host = cpal::default_host();
    let device = select_device(&host, device_name)?;
    let supported = device
        .default_input_config()
        .map_err(|_| AudioError::Backend)?;
    let channels = usize::from(supported.channels());
    let sample_rate = supported.sample_rate();
    if channels == 0 || !(8000..=384000).contains(&sample_rate) {
        return Err(AudioError::UnsupportedFormat);
    }
    let format = supported.sample_format();
    let config: StreamConfig = supported.into();
    let (sender, chunks) = mpsc::sync_channel(AUDIO_QUEUE_CHUNKS);
    let overflowed = Arc::new(AtomicBool::new(false));
    let failed = Arc::new(AtomicBool::new(false));
    let level = CaptureLevel::default();
    let sink = AudioSink {
        level: level.clone(),
        sender,
        overflowed: overflowed.clone(),
        failed: failed.clone(),
    };
    let stream = match format {
        SampleFormat::F32 => sink.open::<f32>(&device, config),
        SampleFormat::F64 => sink.open::<f64>(&device, config),
        SampleFormat::I8 => sink.open::<i8>(&device, config),
        SampleFormat::I16 => sink.open::<i16>(&device, config),
        SampleFormat::I24 => sink.open::<cpal::I24>(&device, config),
        SampleFormat::I32 => sink.open::<i32>(&device, config),
        SampleFormat::U8 => sink.open::<u8>(&device, config),
        SampleFormat::U16 => sink.open::<u16>(&device, config),
        SampleFormat::U24 => sink.open::<cpal::U24>(&device, config),
        SampleFormat::U32 => sink.open::<u32>(&device, config),
        _ => Err(AudioError::UnsupportedFormat),
    }?;
    stream.play().map_err(|_| AudioError::Backend)?;
    Ok(Capture {
        stream,
        level,
        chunks,
        overflowed,
        failed,
        channels,
        sample_rate,
    })
}

fn select_device(host: &cpal::Host, requested: Option<&str>) -> Result<cpal::Device, AudioError> {
    if let Some(requested) = requested {
        let devices = host.input_devices().map_err(|_| AudioError::Backend)?;
        let mut matches = devices.filter(|device| device.to_string() == requested);
        let selected = matches.next().ok_or(AudioError::DeviceNotFound)?;
        if matches.next().is_some() {
            return Err(AudioError::AmbiguousDevice);
        }
        return Ok(selected);
    }
    host.default_input_device().ok_or(AudioError::NoDevice)
}

struct AudioSink {
    level: CaptureLevel,
    sender: SyncSender<Vec<f32>>,
    overflowed: Arc<AtomicBool>,
    failed: Arc<AtomicBool>,
}
impl AudioSink {
    fn open<T>(self, device: &cpal::Device, config: StreamConfig) -> Result<Stream, AudioError>
    where
        T: Sample + SizedSample + Copy + Send + 'static,
        f32: cpal::FromSample<T>,
    {
        let channels = usize::from(config.channels);
        let failure = self.failed.clone();
        device
            .build_input_stream::<T, _, _>(
                config,
                move |input, _| {
                    if input.len() > MAX_CALLBACK_SAMPLES || !input.len().is_multiple_of(channels) {
                        self.overflowed.store(true, Ordering::Release);
                        return;
                    }
                    for block in input.chunks((2048 / channels).max(1) * channels) {
                        let normalized = block
                            .iter()
                            .map(|sample| sample.to_sample::<f32>())
                            .collect::<Vec<_>>();
                        self.level.observe(&normalized);
                        match self.sender.try_send(normalized) {
                            Ok(()) => {}
                            Err(TrySendError::Full(_)) => {
                                self.overflowed.store(true, Ordering::Release);
                                return;
                            }
                            Err(TrySendError::Disconnected(_)) => {
                                self.failed.store(true, Ordering::Release);
                                return;
                            }
                        }
                    }
                },
                move |_| failure.store(true, Ordering::Release),
                None,
            )
            .map_err(|_| AudioError::Backend)
    }
}

pub struct MonoResampler {
    source_rate: u32,
    phase: u32,
    sum: f32,
    channels: usize,
}
impl MonoResampler {
    pub fn new(source_rate: u32, channels: usize) -> Self {
        Self {
            source_rate,
            phase: 0,
            sum: 0.0,
            channels,
        }
    }
    pub fn process(&mut self, input: &[f32]) -> Vec<f32> {
        let mut output =
            Vec::with_capacity(input.len() / self.channels * 16000 / self.source_rate as usize + 1);
        for frame in input.chunks_exact(self.channels) {
            let mono = frame.iter().sum::<f32>() / self.channels as f32;
            let mut duration = 16000;
            while duration > 0 {
                let portion = duration.min(self.source_rate - self.phase);
                self.sum += mono * portion as f32;
                self.phase += portion;
                duration -= portion;
                if self.phase == self.source_rate {
                    output.push((self.sum / self.source_rate as f32).clamp(-1.0, 1.0));
                    self.sum = 0.0;
                    self.phase = 0;
                }
            }
        }
        output
    }
}

#[cfg(test)]
mod tests {
    use super::MonoResampler;
    #[test]
    fn averages_stereo_across_frames() {
        let mut r = MonoResampler::new(32000, 2);
        assert_eq!(
            r.process(&[1., -1., 0.5, 0.5, 0., 0., -0.5, -0.5]),
            vec![0.25, -0.25]
        );
    }
    #[test]
    fn keeps_phase_across_callbacks() {
        let mut r = MonoResampler::new(44100, 1);
        let result: Vec<_> = vec![0.5; 44100]
            .chunks(127)
            .flat_map(|x| r.process(x))
            .collect();
        assert_eq!(result, vec![0.5; 16000]);
    }
    #[test]
    fn handles_low_rate_devices() {
        assert_eq!(
            MonoResampler::new(8000, 1).process(&[0.25, -0.25]),
            vec![0.25, 0.25, -0.25, -0.25]
        );
    }
}
