#[path = "service.session.level.rs"]
mod level;
#[path = "service.session.recovery.rs"]
mod recovery;

use super::engine::Source;
use crate::audio;
use crate::cleanup::clean_final;
use crate::recognition::{self, Detector};
use crate::service::{Output, write_event};
use cpal::traits::StreamTrait;
use recovery::{append_audio, can_emit_partial};
use serde_json::json;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::thread;
use std::time::{Duration, Instant};
use transcribe_cpp::{CancelToken, RunOptions};

const MAX_DURATION: Duration = Duration::from_secs(300);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Control {
    Stop,
    Cancel,
    Shutdown,
}

#[derive(Debug, thiserror::Error)]
pub enum SessionError {
    #[error(transparent)]
    Audio(#[from] audio::AudioError),
    #[error(transparent)]
    Recognition(#[from] recognition::RecognitionError),
    #[error("microphone capture overflowed or disconnected")]
    CaptureLost,
    #[error("recording exceeded the memory bound")]
    TooLong,
}

struct ControlMonitor {
    shutdown: Sender<Control>,
    join: Option<thread::JoinHandle<()>>,
}

impl ControlMonitor {
    fn start(
        receiver: Receiver<Control>,
        shutdown: Sender<Control>,
        stop_requested: std::sync::Arc<std::sync::atomic::AtomicBool>,
        cancel: CancelToken,
        stream: std::sync::Arc<std::sync::Mutex<Option<cpal::Stream>>>,
        failed: std::sync::Arc<std::sync::atomic::AtomicBool>,
        meter: std::sync::Arc<level::Meter>,
    ) -> Self {
        let join = thread::spawn(move || {
            loop {
                let command = match receiver.recv_timeout(Duration::from_millis(100)) {
                    Ok(command) => command,
                    Err(RecvTimeoutError::Disconnected) => break,
                    Err(RecvTimeoutError::Timeout) => {
                        if !cancel.is_cancelled() {
                            let _queued = meter.tick();
                        }
                        continue;
                    }
                };
                meter.stop();
                match command {
                    Control::Stop => stop_requested.store(true, Ordering::Release),
                    Control::Cancel => {
                        cancel.cancel();
                        stop_requested.store(true, Ordering::Release);
                    }
                    Control::Shutdown => break,
                }
                match stream.lock() {
                    Ok(guard) => {
                        if let Some(stream) = guard.as_ref()
                            && stream.pause().is_err()
                        {
                            failed.store(true, Ordering::Release);
                        }
                    }
                    Err(_) => failed.store(true, Ordering::Release),
                }
            }
        });
        Self {
            shutdown,
            join: Some(join),
        }
    }
}

impl Drop for ControlMonitor {
    fn drop(&mut self) {
        let _sent = self.shutdown.send(Control::Shutdown);
        if let Some(join) = self.join.take() {
            let _joined = join.join();
        }
    }
}

pub(super) struct Request {
    pub id: String,
    pub model: Source,
    pub detector_path: PathBuf,
    pub language: String,
    pub device: Option<String>,
    pub cleanup: bool,
    pub want_live: bool,
    pub hold_lease: Option<super::lease::HoldLease>,
}

pub(super) fn spawn(
    output: Output,
    request: Request,
    cancel: CancelToken,
) -> (Sender<Control>, CancelToken, thread::JoinHandle<()>) {
    let Request {
        id,
        model,
        detector_path,
        language,
        device,
        cleanup,
        want_live,
        hold_lease,
    } = request;
    let (control_tx, control_rx) = mpsc::channel();
    if let Some(lease) = hold_lease.as_ref() {
        lease.start_monitor(output.clone(), control_tx.clone());
    }
    let worker_cancel = cancel.clone();
    let worker_shutdown = control_tx.clone();
    let worker = thread::spawn(move || {
        let _cancel_on_exit = super::lease::CancelOnDrop(worker_cancel.clone());
        let stop_requested = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stream = std::sync::Arc::new(std::sync::Mutex::new(None));
        let monitor_failed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let meter = std::sync::Arc::new(level::Meter::new(output.clone(), id.clone()));
        let monitor = ControlMonitor::start(
            control_rx,
            worker_shutdown,
            std::sync::Arc::clone(&stop_requested),
            worker_cancel.clone(),
            std::sync::Arc::clone(&stream),
            std::sync::Arc::clone(&monitor_failed),
            meter.clone(),
        );
        let result = record(
            &output,
            &id,
            &meter,
            model,
            &detector_path,
            &language,
            device.as_deref(),
            want_live,
            &worker_cancel,
            &stop_requested,
            &stream,
            &monitor_failed,
            hold_lease.as_ref(),
        );
        if let Ok(mut active_stream) = stream.lock() {
            *active_stream = None;
        }
        drop(monitor);
        let mut terminal = match result {
            _ if worker_cancel.is_cancelled() => json!({"type":"cancelled","id":id}),
            Ok(raw) if cleanup && language == "en" => {
                let text = clean_final(&raw, &language);
                let candidates = crate::cleanup::candidates::candidates(&text);
                json!({"type":"final","id":id,"text":text,"raw":raw,"candidates":candidates})
            }
            Ok(text) => json!({"type":"final","id":id,"text":text}),
            Err(error) => json!({"type":"error","id":id,"message":error.to_string()}),
        };
        // Recheck after result construction to prevent a lease loss during cleanup from leaking text.
        if worker_cancel.is_cancelled() {
            terminal = json!({"type":"cancelled","id":id});
        }
        // Seal the operation before exposing its terminal event so the next start joins it.
        worker_cancel.cancel();
        write_event(&output, terminal);
    });
    (control_tx, cancel, worker)
}

#[allow(clippy::too_many_arguments)]
fn record(
    output: &Output,
    id: &str,
    meter: &level::Meter,
    model: Source,
    detector_path: &std::path::Path,
    language: &str,
    device: Option<&str>,
    want_live: bool,
    cancel: &CancelToken,
    stop_requested: &std::sync::atomic::AtomicBool,
    stream_handle: &std::sync::Arc<std::sync::Mutex<Option<cpal::Stream>>>,
    monitor_failed: &std::sync::atomic::AtomicBool,
    hold_lease: Option<&super::lease::HoldLease>,
) -> Result<String, SessionError> {
    let hint = model.language_hint(language);
    if cancel.is_cancelled() {
        return Ok(String::new());
    }
    if stop_requested.load(Ordering::Acquire) {
        return Ok(String::new());
    }
    if let Some(lease) = hold_lease
        && !lease.wait_for_initial_confirmation()
    {
        cancel.cancel();
        return Ok(String::new());
    }
    let capture = audio::start(device)?;
    let crate::audio::Capture {
        stream,
        level,
        chunks,
        overflowed,
        failed,
        channels,
        sample_rate,
    } = capture;
    let mut resampler = audio::MonoResampler::new(sample_rate, channels);
    match stream_handle.lock() {
        Ok(mut guard) => *guard = Some(stream),
        Err(_) => return Err(SessionError::CaptureLost),
    }
    if stop_requested.load(Ordering::Acquire) || cancel.is_cancelled() {
        close_stream(stream_handle, monitor_failed);
        return Ok(String::new());
    }
    let started = Instant::now();
    let metering = meter.start(level);
    // Capture is already filling a bounded queue while the weights are verified and loaded.
    let mut recognizer = model.load_preferred(cancel)?;
    if cancel.is_cancelled() {
        return Ok(String::new());
    }
    let mut detector = Detector::load(detector_path)?;
    if cancel.is_cancelled() {
        return Ok(String::new());
    }
    let run_options = RunOptions {
        language: hint,
        ..RunOptions::default()
    };
    let (frame_samples, stream_options) = model.stream_config(want_live);
    let mut live = if want_live && !stop_requested.load(Ordering::Acquire) {
        recognizer.preview(&run_options, &stream_options, cancel)
    } else {
        None
    };
    write_event(
        output,
        json!({"type":"listening","id":id,"live":live.is_some()}),
    );
    let mut audio = Vec::with_capacity(recognition::SAMPLE_RATE * 30);
    let mut pending = Vec::with_capacity(frame_samples);
    let mut speech_window = Vec::with_capacity(recognition::SAMPLE_RATE);
    let mut detected_speech = false;
    while !stop_requested.load(Ordering::Acquire)
        && !cancel.is_cancelled()
        && started.elapsed() < MAX_DURATION
        && audio.len() < recognition::MAX_SAMPLES
    {
        if monitor_failed.load(Ordering::Acquire)
            || overflowed.load(Ordering::Acquire)
            || failed.load(Ordering::Acquire)
        {
            close_stream(stream_handle, monitor_failed);
            return Err(SessionError::CaptureLost);
        }
        let chunk = match chunks.recv_timeout(Duration::from_millis(50)) {
            Ok(chunk) => resampler.process(&chunk),
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => return Err(SessionError::CaptureLost),
        };
        append_audio(&mut audio, &mut pending, &chunk, recognition::MAX_SAMPLES)?;
        while pending.len() >= frame_samples {
            let frame = pending.drain(..frame_samples).collect::<Vec<_>>();
            speech_window.extend_from_slice(&frame);
            if speech_window.len() >= recognition::SAMPLE_RATE {
                detected_speech |= detector.has_speech(&speech_window)?;
                speech_window.clear();
            }
            if cancel.is_cancelled() {
                close_stream(stream_handle, monitor_failed);
                return Ok(String::new());
            }
            if let Some(stream) = live.as_mut() {
                match stream.feed(&frame) {
                    Ok(Some(snapshot))
                        if detected_speech && can_emit_partial(stop_requested, cancel) =>
                    {
                        write_event(
                            output,
                            json!({
                                "type":"partial","id":id,"stable":snapshot.committed,"tentative":snapshot.tentative,
                            }),
                        );
                    }
                    Ok(_) => {}
                    Err(_) if cancel.is_cancelled() => {
                        close_stream(stream_handle, monitor_failed);
                        return Ok(String::new());
                    }
                    Err(_) => {
                        live = None;
                        write_event(output, json!({"type":"listening","id":id,"live":false}));
                    }
                }
            }
        }
    }
    drop(metering);
    close_stream(stream_handle, monitor_failed);
    if monitor_failed.load(Ordering::Acquire)
        || overflowed.load(Ordering::Acquire)
        || failed.load(Ordering::Acquire)
    {
        return Err(SessionError::CaptureLost);
    }
    if cancel.is_cancelled() {
        return Ok(String::new());
    }
    // A stop or duration limit can occur while a slow decoder is consuming an earlier frame.
    // Replay queued capture data even past the wall-clock deadline, capped by the audio bound.
    for captured in chunks.try_iter() {
        if cancel.is_cancelled() {
            return Ok(String::new());
        }
        if audio.len() >= recognition::MAX_SAMPLES {
            break;
        }
        let chunk = resampler.process(&captured);
        append_audio(&mut audio, &mut pending, &chunk, recognition::MAX_SAMPLES)?;
        if audio.len() >= recognition::MAX_SAMPLES {
            break;
        }
    }
    if let Some(stream) = live.as_mut() {
        for frame in pending.chunks(frame_samples) {
            if cancel.is_cancelled() {
                return Ok(String::new());
            }
            match stream.feed(frame) {
                Ok(_) => {}
                Err(_) if cancel.is_cancelled() => return Ok(String::new()),
                Err(_) => {
                    live = None;
                    break;
                }
            }
        }
    }
    if cancel.is_cancelled() {
        return Ok(String::new());
    }
    if !detected_speech && !audio.is_empty() {
        detected_speech = detector.has_speech(&audio)?;
    }
    if !detected_speech {
        return Ok(String::new());
    }

    let stream_result = live.take().map(|stream| stream.finish());
    drop(live);
    recovery::final_text(stream_result, cancel, || {
        recognizer.batch_with_recovery(&model, &audio, &run_options, cancel, &mut detector)
    })
}

fn close_stream(
    stream_handle: &std::sync::Arc<std::sync::Mutex<Option<cpal::Stream>>>,
    failed: &std::sync::atomic::AtomicBool,
) {
    match stream_handle.lock() {
        Ok(mut stream) => *stream = None,
        Err(_) => failed.store(true, Ordering::Release),
    }
}
