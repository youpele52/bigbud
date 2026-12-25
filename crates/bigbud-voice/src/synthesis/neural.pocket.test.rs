use super::*;

fn voice(gain: f32) -> Voice {
    Voice {
        samples: vec![0.1],
        rate: 24_000,
        gain,
    }
}

#[test]
fn punctuation_alone_has_nothing_to_say() {
    for text in ["", " ", "...", "—", "?!", "🎉"] {
        assert!(input(text).unwrap().is_none(), "{text}");
    }
    for text in ["OK.", "3.", "é"] {
        assert!(input(text).unwrap().is_some(), "{text}");
    }
    assert!(input("before\0after").is_err());
}

#[test]
fn dots_inside_words_are_spoken_and_sentence_ends_are_kept() {
    for (text, expected) in [
        ("v2.0.4", "v2 point 0 point 4"),
        ("It costs 3.50.", "It costs 3 point 50."),
        ("README.md and .env", "README dot md and  dot env"),
        ("e.g. this, i.e. that", "e g. this, i e. that"),
        ("U.S.A.", "U S A."),
        ("Done.Next", "Done. Next"),
        ("in 2024.The API.The", "in 2024. The API. The"),
        ("J.Smith uses ASP.NET", "J. Smith uses ASP dot NET"),
        ("$.50", "$ point 50"),
        ("Wait...what? Yes. No.", "Wait...what? Yes. No."),
        ("3.", "3."),
        ("", ""),
    ] {
        assert_eq!(spoken(text), expected);
    }
}

#[test]
fn only_phrases_that_would_be_refused_are_split_and_nothing_is_lost() {
    assert_eq!(phrases("Uses v2.0 now."), ["Uses v2 point 0 now."]);
    let addresses = "192.168.1.10, 10.0.0.1, ".repeat(10);
    let russian = "Готово, все тесты прошли успешно. ".repeat(8);
    for text in [&addresses, &russian] {
        let parts = phrases(text);
        assert!(parts.len() > 1, "{text}");
        assert_eq!(parts.concat(), spoken(text));
        for part in parts {
            assert!(input(&part).unwrap().is_some(), "{part}");
        }
    }
    // Nothing to split at, so this is still refused.
    assert!(input(&phrases(&"中".repeat(255))[0]).is_err());
}

/// Inputs that aborted the engine before the limit existed.
fn overflowing() -> [String; 6] {
    [
        "今天的更新已经完成，所有测试都通过了。".repeat(14),
        "今日の更新は完了しました。すべて合格です。".repeat(13),
        "中".repeat(255),
        format!("Done {}", "→✓□".repeat(81)),
        format!("Done {}", "🎉".repeat(200)),
        format!("a{}", "?".repeat(255)),
    ]
    .map(|text| text.chars().take(256).collect())
}

/// Each costs exactly the limit, or as close as whole characters allow.
fn widest() -> [String; 4] {
    [
        "中".repeat(MAX_TOKENS / 3),
        format!("a{}", "?".repeat((MAX_TOKENS - 1) / 2)),
        format!("a{}", "#".repeat(MAX_TOKENS - 1)),
        "x j ".repeat(MAX_TOKENS / 4),
    ]
}

#[test]
fn text_that_could_overflow_the_model_is_an_error() {
    for text in overflowing() {
        assert!(input(&text).is_err(), "{text}");
    }
    for text in widest() {
        assert!(token_bound(&text) + 1 >= MAX_TOKENS, "{text}");
        assert!(input(&text).unwrap().is_some(), "{text}");
        assert!(input(&format!("{text}中")).is_err(), "{text}");
    }
}

#[test]
fn long_english_and_short_foreign_text_is_accepted() {
    let prose = "The first change keeps your settings when the app restarts. ".repeat(5);
    for text in [
        prose.chars().take(256).collect(),
        "C L I ".repeat(80),
        spoken(&format!(
            "Affected: {}please upgrade.",
            "2.0.4, ".repeat(18)
        )),
        "3".repeat(256),
        "Où êtes-vous allé cet été ? Voilà, c'est déjà réglé.".repeat(4),
        "Größe geändert, Prüfung läuft.".to_owned(),
        "今天的更新已经完成，所有测试都通过了。".to_owned(),
        "Готово. Все тесты прошли.".to_owned(),
        "Done ✓ → next step 🎉".to_owned(),
    ] {
        assert!(input(&text).unwrap().is_some(), "{text}");
    }
}

#[test]
fn limits_grow_with_the_text_up_to_the_engine_maximum() {
    assert_eq!(frame_limit("OK."), 32);
    assert_eq!(frame_limit("v2.0.4"), 63);
    assert_eq!(frame_limit(&"a".repeat(120)), 275);
    assert_eq!(frame_limit(&"é".repeat(120)), 275);
    assert_eq!(frame_limit(&"a".repeat(1000)), MAX_FRAMES);
}

#[test]
fn retries_a_runaway_with_the_next_seed_and_never_returns_it() {
    let limit = frame_limit("OK.") * FRAME_SAMPLES;
    let mut seen = Vec::new();
    let (samples, tries) = bounded("OK.", &voice(1.0), |extra| {
        seen.push(extra.to_str().unwrap().to_owned());
        Ok(vec![0.1; if seen.len() == 1 { limit } else { limit - 1 }])
    })
    .unwrap();
    assert_eq!((samples.len(), tries), (limit - 1, 2));
    assert_eq!(
        seen,
        [42, 43].map(|seed| format!(
            r#"{{"seed":{seed},"max_frames":32,"min_char_in_sentence":100000,"max_char_in_sentence":100000}}"#
        ))
    );
    let mut calls = 0;
    let result = bounded("OK.", &voice(1.0), |_| {
        calls += 1;
        Ok(vec![0.1; limit])
    });
    assert!(result.is_err());
    assert_eq!(calls, 3);
    assert!(bounded("OK.", &voice(1.0), |_| Err(Unavailable)).is_err());
}

#[test]
fn levels_quiet_voices_without_clipping() {
    let play = |gain, sample: f32| {
        bounded("OK.", &voice(gain), |_| Ok(vec![sample, -sample / 2.0]))
            .unwrap()
            .0
    };
    assert_eq!(play(4.0, 0.1), [0.4, -0.2]);
    assert!((play(4.0, 0.5)[0] - PEAK).abs() < 1e-6);
    assert!((play(1.0, 0.1)[0] - 0.1).abs() < 1e-6);
}

const SHORT: [&str; 24] = [
    "OK.",
    "No",
    "Yes.",
    "Done.",
    "Fixed.",
    "Step 1:",
    "All done.",
    "e.g.",
    "v2.0.4",
    "main",
    "Why?",
    "3.",
    "Hi!",
    "Tests pass.",
    "npm install",
    "42",
    "Thanks!",
    "README.md",
    "Next steps:",
    "Not yet.",
    "i.e.",
    "Error:",
    "a",
    "Ready?",
];
const LONG: [&str; 8] = [
    "The server is ready. All tests passed, and the update is available.",
    "Her technician can download the untitled remix before the meeting on Thursday.",
    "The CLI discovers subagents in src/voice/pack.controller.ts and translates 3 formats.",
    "The server now runs on version 2.0.4",
    "I changed the settings in package.json and README.md",
    "The build finished without any warnings. Done.",
    "Would you like me to restart the development server now? OK.",
    "The first change keeps your settings when the app restarts, the second one makes downloads resume after a lost connection, and the last one shows a clear message when a model cannot be loaded. You can try all three in the settings window right now. Ready?",
];

fn save(path: &Path, samples: &[f32]) {
    let bytes = samples.len() as u32 * 2;
    let mut wav = b"RIFF".to_vec();
    wav.extend((36 + bytes).to_le_bytes());
    wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    wav.extend(24_000_u32.to_le_bytes());
    wav.extend(48_000_u32.to_le_bytes());
    wav.extend(b"\x02\0\x10\0data");
    wav.extend(bytes.to_le_bytes());
    for sample in samples {
        wav.extend(((sample * 32_767.0) as i16).to_le_bytes());
    }
    fs::write(path, wav).unwrap();
}

fn chosen() -> Vec<i32> {
    std::env::var("BIGBUD_TTS_VOICES").map_or_else(
        |_| (0..VOICES).collect(),
        |list| list.split(',').map(|id| id.parse().unwrap()).collect(),
    )
}

/// Set BIGBUD_TTS_VOICES to test some voices only, such as "0,3", and BIGBUD_TTS_SAMPLES to a folder to keep the normal sentences for listening.
#[test]
#[ignore = "requires the verified Pocket TTS pack; no device playback"]
fn every_voice_ends_short_phrases_by_itself() {
    let root = std::path::PathBuf::from(std::env::var_os("BIGBUD_TTS_PACK_ROOT").unwrap());
    let folder = std::env::var_os("BIGBUD_TTS_SAMPLES").map(std::path::PathBuf::from);
    let start = std::time::Instant::now();
    let engine = super::super::Engine::load(&root, super::super::Pack::Pocket).unwrap();
    eprintln!("load {:?}", start.elapsed());
    let mut failed = Vec::new();
    for voice in chosen() {
        let (mut retried, mut spent, mut heard) = (Vec::new(), 0.0, 0.0);
        let (mut energy, mut count) = (0.0_f64, 0);
        let mut kept = Vec::new();
        for text in LONG.iter().chain(&SHORT) {
            let begin = std::time::Instant::now();
            let Ok(result) = engine.speak_text(&phrases(text).concat(), voice) else {
                failed.push((voice, *text));
                continue;
            };
            spent += begin.elapsed().as_secs_f64();
            let (samples, tries) = result.unwrap();
            heard += samples.len() as f64 / 24_000.0;
            if tries > 1 {
                retried.push((*text, tries));
            }
            if LONG.contains(text) {
                energy += samples.iter().map(|s| f64::from(*s).powi(2)).sum::<f64>();
                count += samples.len();
            }
            if LONG.contains(text) || matches!(*text, "OK." | "All done." | "Next steps:") {
                kept.extend(samples);
                kept.extend([0.0; 9_600]);
            }
        }
        let level = (energy / f64::from(count as u32)).sqrt();
        eprintln!(
            "voice {voice}: level {level:.4}, real-time factor {:.3}, retried {retried:?}",
            spent / heard
        );
        if let Some(folder) = &folder {
            save(
                &folder.join(format!("pocket-voice-{}.wav", voice + 1)),
                &kept,
            );
        }
    }
    assert!(failed.is_empty(), "runaway after every retry: {failed:?}");
}

/// The engine aborts the test process if the limit is wrong. Runaways are fine
/// here: they fill the most of the model, and end as an ordinary error.
#[test]
#[ignore = "requires the verified Pocket TTS pack; no device playback"]
fn no_voice_overflows_the_model() {
    let root = std::path::PathBuf::from(std::env::var_os("BIGBUD_TTS_PACK_ROOT").unwrap());
    let engine = super::super::Engine::load(&root, super::super::Pack::Pocket).unwrap();
    for voice in chosen() {
        for text in overflowing() {
            assert!(engine.speak_text(&text, voice).is_err(), "{voice}: {text}");
        }
        for text in widest() {
            let begin = std::time::Instant::now();
            let tries = engine.speak_text(&text, voice).map(|r| r.unwrap().1);
            let start: String = text.chars().take(4).collect();
            eprintln!("voice {voice}: {start:?} {tries:?} {:?}", begin.elapsed());
        }
        assert!(engine.speak_text("All done.", voice).is_ok(), "{voice}");
        let mut parts = 0;
        let addresses = "Allow 192.168.1.10, 10.0.0.1 and 172.16.0.5. ".repeat(6);
        let spoke = engine.synthesize(&addresses, voice, 1.0, |samples| {
            parts += usize::from(!samples.is_empty());
            Ok(())
        });
        assert!(spoke.is_ok() && parts > 1, "{voice}: {parts}");
    }
}
