use super::{Result, Unavailable};
use cpal::{
    FromSample, SampleFormat, SizedSample,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

const SOURCE_RATE: usize = 24_000;

// One producer on the worker thread and one real-time consumer. No foreign
// memory, allocation, locks, logging or blocking inside the device callback.
struct Queue {
    slots: Vec<AtomicU32>,
    written: AtomicUsize,
    read: AtomicUsize,
    failed: AtomicBool,
    drained: AtomicBool,
}

impl Queue {
    fn new(capacity: usize) -> Self {
        Self {
            slots: (0..capacity).map(|_| AtomicU32::new(0)).collect(),
            written: AtomicUsize::new(0),
            read: AtomicUsize::new(0),
            failed: AtomicBool::new(false),
            drained: AtomicBool::new(false),
        }
    }

    fn pump(&self, source: &[f32], rate: usize, total: usize) {
        let written = self.written.load(Ordering::Relaxed);
        let end = total.min(self.read.load(Ordering::Acquire) + self.slots.len());
        for frame in written..end {
            let phase = frame * SOURCE_RATE;
            let index = phase / rate;
            let fraction = (phase % rate) as f32 / rate as f32;
            let Some(&first) = source.get(index) else {
                self.failed.store(true, Ordering::Release);
                return;
            };
            let next = source.get(index + 1).copied().unwrap_or(first);
            let sample = (first * (1.0 - fraction) + next * fraction).clamp(-1.0, 1.0);
            if let Some(slot) = self.slots.get(frame % self.slots.len()) {
                slot.store(sample.to_bits(), Ordering::Relaxed);
            }
        }
        self.written.store(end, Ordering::Release);
    }

    fn pull<T: SizedSample + FromSample<f32>>(&self, output: &mut [T], channels: usize) -> usize {
        let mut read = self.read.load(Ordering::Relaxed);
        let written = self.written.load(Ordering::Acquire);
        output.fill(T::EQUILIBRIUM);
        if self.failed.load(Ordering::Acquire) {
            return read;
        }
        for frame in output.chunks_exact_mut(channels).take(written - read) {
            if let Some(slot) = self.slots.get(read % self.slots.len()) {
                frame.fill(T::from_sample(f32::from_bits(slot.load(Ordering::Relaxed))));
            }
            read += 1;
        }
        self.read.store(read, Ordering::Release);
        read
    }
}

pub(super) fn play(source: &[f32]) -> Result<()> {
    let device = cpal::default_host()
        .default_output_device()
        .ok_or(Unavailable)?;
    let config = device.default_output_config().map_err(|_| Unavailable)?;
    match config.sample_format() {
        SampleFormat::F32 => stream::<f32>(&device, config, source),
        SampleFormat::F64 => stream::<f64>(&device, config, source),
        SampleFormat::I8 => stream::<i8>(&device, config, source),
        SampleFormat::I16 => stream::<i16>(&device, config, source),
        SampleFormat::I24 => stream::<cpal::I24>(&device, config, source),
        SampleFormat::I32 => stream::<i32>(&device, config, source),
        SampleFormat::U8 => stream::<u8>(&device, config, source),
        SampleFormat::U16 => stream::<u16>(&device, config, source),
        SampleFormat::U24 => stream::<cpal::U24>(&device, config, source),
        SampleFormat::U32 => stream::<u32>(&device, config, source),
        _ => Err(Unavailable),
    }
}
fn stream<T: SizedSample + FromSample<f32> + 'static>(
    device: &cpal::Device,
    config: cpal::SupportedStreamConfig,
    source: &[f32],
) -> Result<()> {
    let rate = config.sample_rate() as usize;
    let channels = usize::from(config.channels());
    if !(8_000..=384_000).contains(&rate) || !(1..=32).contains(&channels) {
        return Err(Unavailable);
    }
    let total = (source.len() * rate).div_ceil(SOURCE_RATE);
    let queue = Arc::new(Queue::new(rate / 2));
    queue.pump(source, rate, total);
    let consumer = Arc::clone(&queue);
    let errors = Arc::clone(&queue);
    let mut last_playback = None;
    let stream = device
        .build_output_stream::<T, _, _>(
            config.into(),
            move |output, info| {
                let time = info.timestamp();
                if let Some(end) = last_playback {
                    output.fill(T::EQUILIBRIUM);
                    if time.callback >= end {
                        consumer.drained.store(true, Ordering::Release);
                    }
                } else if consumer.pull(output, channels) == total {
                    // The callback writes ahead of the DAC. Wait for the final
                    // buffer to actually drain before acknowledging this phrase.
                    let duration =
                        Duration::from_secs_f64((output.len() / channels) as f64 / rate as f64);
                    last_playback = Some(time.playback + duration);
                }
            },
            move |_| errors.failed.store(true, Ordering::Release),
            None,
        )
        .map_err(|_| Unavailable)?;
    stream.play().map_err(|_| Unavailable)?;
    let deadline = Instant::now() + Duration::from_secs_f64(total as f64 / rate as f64 + 3.0);
    loop {
        if queue.failed.load(Ordering::Acquire) || Instant::now() >= deadline {
            return Err(Unavailable);
        }
        if queue.drained.load(Ordering::Acquire) {
            return Ok(());
        }
        queue.pump(source, rate, total);
        thread::sleep(Duration::from_millis(5));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resamples_wraps_and_zero_fills_without_replaying() {
        let queue = Queue::new(3);
        let source = [0.0, 1.0, 0.0];
        let mut stereo = [9.0; 8];
        queue.pump(&source, 48_000, 6);
        assert_eq!(queue.pull(&mut stereo, 2), 3);
        assert_eq!(stereo, [0.0, 0.0, 0.5, 0.5, 1.0, 1.0, 0.0, 0.0]);
        queue.pump(&source, 48_000, 6);
        assert_eq!(queue.pull(&mut stereo, 2), 6);
        assert_eq!(stereo, [0.5, 0.5, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
        assert_eq!(queue.pull(&mut stereo, 2), 6);
        assert_eq!(stereo, [0.0; 8]);
    }

    #[test]
    fn integer_pcm_uses_midpoint_for_unsigned_silence() {
        let queue = Queue::new(2);
        queue.pump(&[-1., 0.5], SOURCE_RATE, 2);
        let mut out = [0u16; 3];
        assert_eq!(queue.pull(&mut out, 1), 2);
        assert_eq!(out, [0, 49152, 32768]);
    }

    #[test]
    fn device_failure_mutes_already_queued_frames() {
        let queue = Queue::new(2);
        queue.pump(&[0.5, 0.5], SOURCE_RATE, 2);
        queue.failed.store(true, Ordering::Release);
        let mut mono = [1.0; 2];
        assert_eq!(queue.pull(&mut mono, 1), 0);
        assert_eq!(mono, [0.0; 2]);
    }
}
