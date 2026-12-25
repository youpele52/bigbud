use std::{env, path::PathBuf};

#[path = "neural.ffi.rs"]
mod ffi;
#[path = "neural.lexicon.rs"]
mod lexicon;
#[path = "neural.output.rs"]
mod output;

#[derive(Clone, Copy, Debug)]
struct Unavailable;
type Result<T> = std::result::Result<T, Unavailable>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Pack {
    Kokoro,
    Kitten,
    KittenMicro,
    KittenMini,
    KokoroFull,
    Pocket,
}

impl Pack {
    fn name(self) -> &'static str {
        match self {
            Self::Kokoro => "kokoro",
            Self::Kitten => "kitten",
            Self::KittenMicro => "kitten-micro",
            Self::KittenMini => "kitten-mini",
            Self::KokoroFull => "kokoro-full",
            Self::Pocket => "pocket",
        }
    }

    fn speakers(self) -> i32 {
        match self {
            Self::Kokoro | Self::KokoroFull => 54,
            Self::Kitten | Self::KittenMicro | Self::KittenMini => 8,
            Self::Pocket => ffi::POCKET_VOICES,
        }
    }
}

fn selection(id: &str) -> Result<(Pack, i32)> {
    let (name, index) = id.split_once(':').ok_or(Unavailable)?;
    let pack = match name {
        "kokoro" => Pack::Kokoro,
        "kitten" => Pack::Kitten,
        "kitten-micro" => Pack::KittenMicro,
        "kitten-mini" => Pack::KittenMini,
        "kokoro-full" => Pack::KokoroFull,
        "pocket" => Pack::Pocket,
        _ => return Err(Unavailable),
    };
    if index.is_empty() || !index.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Unavailable);
    }
    let speaker = index.parse::<i32>().map_err(|_| Unavailable)?;
    if speaker >= pack.speakers() {
        return Err(Unavailable);
    }
    Ok((pack, speaker))
}

pub(super) struct Model {
    root: PathBuf,
    pack: Pack,
    engine: ffi::Engine,
}

fn render(
    cache: &mut Option<Model>,
    root: PathBuf,
    id: &str,
    text: &str,
    speed: f32,
) -> Result<()> {
    let (pack, speaker) = selection(id)?;
    if !root.is_absolute()
        || !(0.5..=2.0).contains(&speed)
        || text.is_empty()
        || text.chars().count() > 256
    {
        return Err(Unavailable);
    }
    if cache
        .as_ref()
        .is_none_or(|model| model.pack != pack || model.root != root)
    {
        // Never hold two inference sessions, even while changing packs.
        *cache = None;
        let engine = ffi::Engine::load(&root, pack)?;
        *cache = Some(Model { root, pack, engine });
    }
    let model = cache.as_ref().ok_or(Unavailable)?;
    model.engine.synthesize(text, speaker, speed, output::play)
}

pub(super) fn runtime_available() -> bool {
    probe(env::var_os("BIGBUD_TTS_PACK_ROOT").map(PathBuf::from))
}
fn probe(root: Option<PathBuf>) -> bool {
    root.is_some_and(|path| ffi::Runtime::load(&path).is_ok())
}

pub(super) fn speak(
    cache: &mut Option<Model>,
    id: &str,
    text: &str,
    speed: f32,
) -> std::result::Result<(), ()> {
    let root = env::var_os("BIGBUD_TTS_PACK_ROOT").ok_or(())?;
    render(cache, root.into(), id, text, speed).map_err(|_| {
        *cache = None;
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_fails_closed_without_a_managed_runtime() {
        assert!(!probe(None));
        assert!(!probe(Some("relative".into())));
        assert!(!probe(Some(
            env::temp_dir().join("bigbud-missing-probe-root")
        )));
    }

    #[test]
    #[ignore = "requires both verified local neural packs; no device playback"]
    fn installed_packs_synthesize() {
        synthesize_packs([Pack::Kokoro, Pack::Kitten]);
    }

    #[test]
    #[ignore = "requires verified Kitten Micro and Mini packs; no device playback"]
    fn additional_packs_synthesize() {
        synthesize_packs([Pack::KittenMicro, Pack::KittenMini]);
    }

    #[test]
    #[ignore = "requires the verified full-quality Kokoro pack; no device playback"]
    fn full_quality_pack_synthesizes() {
        synthesize_packs([Pack::KokoroFull]);
    }

    fn synthesize_packs<const N: usize>(packs: [Pack; N]) {
        let root = PathBuf::from(env::var_os("BIGBUD_TTS_PACK_ROOT").expect("installed pack root"));
        assert!(root.is_absolute());
        for pack in packs {
            let start = std::time::Instant::now();
            let engine = ffi::Engine::load(&root, pack).expect("load verified model");
            eprintln!("{pack:?} load {:?}", start.elapsed());
            engine.verify_dictionary();
            for (run, sample) in [
                "The server is ready.",
                "Her technician can download the untitled remix.",
                "The CLI discovers subagents and translates formats.",
            ]
            .iter()
            .enumerate()
            {
                let begin = std::time::Instant::now();
                let mut count = 0;
                engine
                    .synthesize(sample, 0, 1.0, |samples| {
                        count += samples.len();
                        Ok(())
                    })
                    .expect("synthetic speech");
                assert!(count > 0);
                let elapsed = begin.elapsed();
                let factor = elapsed.as_secs_f64() * 24000.0 / count as f64;
                eprintln!(
                    "{pack:?} run {run}: {} mono samples at 24 kHz, {elapsed:?}, real-time factor {factor:.3}",
                    count
                );
            }
        }
    }

    #[test]
    fn restricts_pack_ids_and_speaker_ranges() {
        assert_eq!(selection("kokoro:53").unwrap(), (Pack::Kokoro, 53));
        assert_eq!(selection("kitten-mini:7").unwrap(), (Pack::KittenMini, 7));
        assert_eq!(selection("kitten-micro:7").unwrap(), (Pack::KittenMicro, 7));
        assert_eq!(selection("kokoro-full:53").unwrap(), (Pack::KokoroFull, 53));
        assert_eq!(selection("pocket:1").unwrap(), (Pack::Pocket, 1));
        assert_eq!(selection("kitten:0").unwrap(), (Pack::Kitten, 0));
        for id in [
            "kitten:8",
            "kitten-mini:8",
            "kitten-micro:8",
            "kokoro:54",
            "kokoro-full:54",
            "pocket:2",
            "../kokoro:0",
            "other:0",
            "kokoro:0:1",
            "kitten:-1",
            "kitten:+1",
            "kitten:",
            "kokoro:9999999999999",
        ] {
            assert!(selection(id).is_err());
        }
    }

    #[test]
    fn refuses_relative_or_absent_assets_before_loading_native_code() {
        let mut cache = None;
        for path in ["relative", "/dev/null/nonexistent"] {
            assert!(render(&mut cache, path.into(), "kitten:0", "Test.", 1.0).is_err());
            assert!(cache.is_none());
        }
    }
}
