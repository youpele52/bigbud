use bigbud_voice::recognition::{Detector, MAX_SAMPLES, Recognizer, SAMPLE_RATE};
use std::{env, error::Error, fs::File, io::Read, path::Path, time::Instant};
use transcribe_cpp::{Backend, BackendMask, CancelToken, RunOptions};

#[cfg(feature = "onnx")]
use bigbud_voice::{onnx::Decoder, packages};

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

#[cfg(any(test, feature = "onnx"))]
fn tail_matches(text: &str, required_tail: &str) -> bool {
    text.split_whitespace().last().is_some_and(|tail| {
        tail.trim_matches(|c: char| !c.is_alphanumeric())
            .eq_ignore_ascii_case(required_tail)
    })
}

#[cfg(any(test, feature = "onnx"))]
fn package_result_valid(previews: usize, preview_tail: bool, final_tail: bool) -> bool {
    previews >= 2 && preview_tail && final_tail
}

#[cfg(feature = "onnx")]
fn qualify_package(args: &[std::ffi::OsString]) -> Result<()> {
    let [id, directory, file, fixture @ ..] = args else {
        return Err("Expected --package PACKAGE PACKAGE_DIR PCM16LE [LOCALE]".into());
    };
    let id = id.to_str().ok_or("Invalid package id")?;
    let package = packages::find(id).ok_or("Unknown pinned package")?;
    let locale = fixture
        .first()
        .and_then(|value| value.to_str())
        .unwrap_or("en-NG");
    if fixture.len() > 1 || !package.supports(locale) {
        return Err("Unsupported package fixture language".into());
    }
    let pcm = audio(Path::new(file))?;
    let decoder = Decoder::load(package, Path::new(directory))?;
    let cancel = CancelToken::new();
    let required_tail = match locale {
        "en" | "en-NG" | "pcm" => "lost",
        "ha" | "ig" | "yo" => return Err("No reviewed tail fixture for this language".into()),
        _ => return Err("No reviewed tail fixture for this language".into()),
    };
    let mut stream = decoder.start(&cancel, true);
    let mut previews = 0;
    let mut previous = String::new();
    let mut preview_tail_passed = false;
    for frame in pcm.chunks(SAMPLE_RATE / 2) {
        if let Some((stable, tentative)) = stream.feed(frame)? {
            let preview = format!("{stable}{tentative}");
            if !preview.trim().is_empty() && preview != previous {
                previews += 1;
                preview_tail_passed |= tail_matches(&preview, required_tail);
            }
            previous = preview;
        }
    }
    let final_text = stream.finish()?;
    let final_tail_passed = tail_matches(&final_text, required_tail);
    let mut hidden = decoder.start(&cancel, false);
    for frame in pcm.chunks(SAMPLE_RATE / 2) {
        if hidden.feed(frame)?.is_some() {
            return Err("Disabled previews emitted text".into());
        }
    }
    if hidden.finish()? != final_text {
        return Err("Preview preference changed the final transcript".into());
    }
    let mut silent = decoder.start(&cancel, true);
    for _ in 0..12 {
        if silent
            .feed(&[0.0; SAMPLE_RATE / 2])?
            .is_some_and(|(stable, tentative)| {
                !stable.trim().is_empty() || !tentative.trim().is_empty()
            })
        {
            return Err("Silence produced a preview".into());
        }
    }
    if !silent.finish()?.is_empty() {
        return Err("Silence produced a transcript".into());
    }
    let mut interrupted = decoder.start(&cancel, true);
    let _preview = interrupted.feed(pcm.get(..pcm.len().min(SAMPLE_RATE)).ok_or("Missing PCM")?)?;
    cancel.cancel();
    if interrupted.finish().is_ok() {
        return Err("Cancelled stream finalized".into());
    }
    let metadata = package.metadata(false, false);
    let preview_mode = metadata
        .get("previewMode")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("unknown");
    println!(
        "package={} digest={} profile={} preview_mode={} previews={} preview_tail_passed={} final_tail_passed={}",
        package.id,
        package.digest(),
        package.profile.contract(),
        preview_mode,
        previews,
        preview_tail_passed,
        final_tail_passed,
    );
    if !package_result_valid(previews, preview_tail_passed, final_tail_passed) {
        return Err("Package preview count or final tail check failed".into());
    }
    Ok(())
}

fn main() -> Result<()> {
    let mut args = env::args_os().skip(1).peekable();
    if args.peek().is_some_and(|arg| arg == "--package") {
        args.next();
        let package_args: Vec<_> = args.collect();
        #[cfg(feature = "onnx")]
        return qualify_package(&package_args);
        #[cfg(not(feature = "onnx"))]
        {
            let _ = package_args;
            return Err("Package qualification requires the onnx feature".into());
        }
    }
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
            engine.batch(&pcm, &options, &cancel)?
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

#[cfg(test)]
mod tests {
    use super::{package_result_valid, tail_matches};
    use bigbud_voice::packages::PACKAGES;

    #[test]
    fn pinned_package_profiles_have_contract_and_preview_labels() {
        let identities = PACKAGES
            .iter()
            .map(|p| p.digest())
            .collect::<std::collections::BTreeSet<_>>();
        assert_eq!(identities.len(), PACKAGES.len());
        let profiles: Vec<_> = PACKAGES
            .iter()
            .map(|package| {
                (
                    package.profile.contract(),
                    package
                        .metadata(false, false)
                        .get("previewMode")
                        .and_then(serde_json::Value::as_str)
                        .unwrap()
                        .to_owned(),
                )
            })
            .collect();
        assert!(profiles.contains(&(
            "sherpa-onnx-2.0.4/online-rnnt-16k-80-greedy-pad2560-24000-tags-v1",
            "streaming".to_owned()
        )));
        assert!(profiles.contains(&(
            "sherpa-onnx-2.0.4/nemo-rnnt-16k-80-greedy-phrase12-preview4-tags-v1",
            "windowed".to_owned()
        )));
        assert!(package_result_valid(2, true, true));
        assert!(!package_result_valid(1, true, true));
        assert!(!package_result_valid(2, false, true));
        assert!(tail_matches("... not lost.", "lost"));
        assert!(!tail_matches("... lost already", "lost"));
    }
}
