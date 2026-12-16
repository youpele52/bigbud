use bigbud_voice::recognition::{Detector, MAX_SAMPLES, Recognizer, SAMPLE_RATE};
use std::{env, error::Error, fs::File, io::Read, path::Path, time::Instant};
use transcribe_cpp::{Backend, BackendMask, CancelToken, RunOptions};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

fn audio(path: &Path) -> Result<Vec<f32>> {
    let mut bytes = Vec::new();
    File::open(path)?
        .take((MAX_SAMPLES * 2 + 1) as u64)
        .read_to_end(&mut bytes)?;
    if bytes.is_empty() || !bytes.len().is_multiple_of(2) {
        return Err("Expected bounded PCM16LE".into());
    }
    Ok(bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| f32::from(i16::from_le_bytes(*pair)) / 32768.0)
        .collect())
}

fn main() -> Result<()> {
    let mut args = env::args_os().skip(1).peekable();
    let paced = args.next_if(|arg| arg == "--paced").is_some();
    let args: Vec<_> = args.collect();
    let [device, mode, weights, detector, file, fixture @ ..] = args.as_slice() else {
        return Err(
            "Expected [--paced] cpu|metal|vulkan live|fast|batch|silence MODEL VAD PCM16LE [LOCALE [auto]]"
                .into(),
        );
    };
    let (locale, expected) = match fixture.first().and_then(|v| v.to_str()) {
        Some("fr-FR") => ("fr-FR", ["paramètres", "microphone", "dernière phrase"]),
        Some("es-ES") => ("es-ES", ["ventana", "micrófono", "última frase"]),
        Some("en-US") => ("en-US", ["settings", "microphone", "not lost"]),
        None if fixture.is_empty() => ("en", ["settings", "microphone", "not lost"]),
        _ => return Err("Unknown synthetic fixture".into()),
    };
    let auto = match fixture {
        [] | [_] => false,
        [_, setting] if setting == "auto" => true,
        _ => return Err("Expected optional auto mode".into()),
    };
    let backend = match device.to_str() {
        Some("cpu") => Backend::Cpu,
        Some("metal") => Backend::Metal,
        Some("vulkan") => Backend::Vulkan,
        _ => return Err("Invalid device".into()),
    };
    transcribe_cpp::disable_logging();
    transcribe_cpp::init_backends_with(None::<&Path>, BackendMask::for_backend(backend))?;
    let pcm = audio(file.as_ref())?;
    let mut vad = Detector::load(detector.as_ref())?;
    let speech = vad.has_speech(&pcm)?;
    println!("audio={} speech={speech}", bigbud_voice::audio_backend());
    if mode == "silence" {
        if speech {
            return Err("Silence classified as speech".into());
        }
        return Ok(());
    }
    if !speech {
        return Err("No speech detected".into());
    }
    let load = Instant::now();
    let mut engine = Recognizer::load(weights.as_ref(), backend)?;
    println!(
        "backend={} load_ms={} streaming={}",
        engine.backend,
        load.elapsed().as_millis(),
        engine.streaming
    );
    let cancel = CancelToken::new();
    let options = RunOptions {
        language: (!auto).then(|| locale.to_owned()),
        ..Default::default()
    };
    for _ in 0..2 {
        let start = Instant::now();
        let final_text = if mode == "live" || mode == "fast" {
            let tuning = transcribe_cpp::StreamOptions {
                family: (mode == "fast").then_some(
                    transcribe_cpp::StreamExtension::ParakeetBuffered(
                        transcribe_cpp::ParakeetBufferedStreamOptions {
                            left_ms: None,
                            chunk_ms: Some(560),
                            right_ms: Some(560),
                        },
                    ),
                ),
                ..Default::default()
            };
            let mut stream = engine.start(&options, &tuning, &cancel)?;
            let mut updates = 0;
            let mut first = None;
            let mut samples = 0;
            let mut audio_time = std::time::Duration::ZERO;
            let mut max_lag = std::time::Duration::ZERO;
            for frame in pcm.chunks(SAMPLE_RATE / 10) {
                samples += frame.len();
                audio_time =
                    std::time::Duration::from_secs_f64(samples as f64 / SAMPLE_RATE as f64);
                if paced {
                    std::thread::sleep(audio_time.saturating_sub(start.elapsed()));
                }
                let update = stream.feed(frame)?;
                let elapsed = start.elapsed();
                max_lag = max_lag.max(elapsed.saturating_sub(audio_time));
                if let Some(text) = update
                    && !text.display().trim().is_empty()
                {
                    first.get_or_insert((audio_time.as_millis(), elapsed.as_millis()));
                    updates += 1;
                }
            }
            let stop = Instant::now();
            let text = stream.finish()?;
            let flush = stop.elapsed();
            let (offset, elapsed) = first.ok_or("No preview before finalization")?;
            println!(
                "updates={updates} first_audio_ms={offset} first_elapsed_ms={elapsed} flush_ms={}",
                flush.as_millis()
            );
            if paced {
                println!(
                    "max_feed_lag_ms={} end_to_final_ms={}",
                    max_lag.as_millis(),
                    start.elapsed().saturating_sub(audio_time).as_millis()
                );
            }
            if updates < 2 {
                return Err("Expected multiple previews".into());
            }
            text
        } else if mode == "batch" {
            engine.batch(&pcm, &options, &cancel, &mut vad)?
        } else {
            return Err("Invalid mode".into());
        };
        let normalized = final_text.to_lowercase();
        let complete = expected.iter().all(|keyword| normalized.contains(keyword));
        println!(
            "elapsed_ms={} fixture_complete={complete}",
            start.elapsed().as_millis()
        );
        if !complete {
            return Err("Missing synthetic fixture keywords".into());
        }
    }
    Ok(())
}
