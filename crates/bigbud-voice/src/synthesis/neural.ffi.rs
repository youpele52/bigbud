//! 64-bit desktop ABI from sherpa-onnx v2.0.4, sherpa-onnx/c-api/c-api.h.
//! Unused model configs are zeroed, 8-byte aligned storage of their C sizes.
use super::{Pack, Result, Unavailable, lexicon::Lexicon};
use std::{
    ffi::{CStr, CString, c_char, c_void},
    mem::{offset_of, size_of},
    path::Path,
    ptr::{self, NonNull},
};

type Str = *const c_char;
#[repr(C)]
#[derive(Default)]
struct Kokoro {
    model: Str,
    voices: Str,
    tokens: Str,
    data_dir: Str,
    length_scale: f32,
    dict_dir: Str,
    lexicon: Str,
    lang: Str,
}

#[repr(C)]
#[derive(Default)]
struct Kitten {
    model: Str,
    voices: Str,
    tokens: Str,
    data_dir: Str,
    length_scale: f32,
    lexicon: Str,
}

#[repr(C)]
#[derive(Default)]
struct Config {
    vits: [u64; 7],
    threads: i32,
    debug: i32,
    provider: Str,
    matcha: [u64; 7],
    kokoro: Kokoro,
    kitten: Kitten,
    zipvoice: [u64; 8],
    pocket: pocket::Config,
    supertonic: [u64; 7],
    rule_fsts: Str,
    max_sentences: i32,
    rule_fars: Str,
    silence_scale: f32,
}

#[repr(C)]
#[derive(Default)]
struct Generation {
    silence_scale: f32,
    speed: f32,
    sid: i32,
    // The reference clip, steps and options below are only set for Pocket TTS.
    reference_audio: *const f32,
    reference_audio_len: i32,
    reference_sample_rate: i32,
    reference_text: Str,
    num_steps: i32,
    extra: Str,
    phonemes: *const i32,
    lengths: *const i32,
    sentences: i32,
    unused_tokens: [u64; 3],
}

#[repr(C)]
struct Generated {
    samples: *const f32,
    count: i32,
    rate: i32,
}

// Checked against clang's record layout for the pinned public C header.
const _: () = {
    assert!(size_of::<Config>() == 456);
    assert!(offset_of!(Config, kokoro) == 128);
    assert!(offset_of!(Config, kitten) == 192);
    assert!(offset_of!(Config, pocket) == 304);
    assert!(offset_of!(Config, rule_fsts) == 424);
    assert!(size_of::<Generation>() == 104);
    assert!(offset_of!(Generation, reference_audio) == 16);
    assert!(offset_of!(Generation, extra) == 48);
    assert!(offset_of!(Generation, phonemes) == 56);
    assert!(offset_of!(Generation, sentences) == 72);
    assert!(size_of::<Generated>() == 16);
};

#[cfg_attr(unix, path = "neural.unix.rs")]
#[cfg_attr(windows, path = "neural.windows.rs")]
mod loader;
use loader::Library;

fn path_string(path: &Path) -> Result<CString> {
    CString::new(path.to_str().ok_or(Unavailable)?).map_err(|_| Unavailable)
}

type Handle = *const c_void;
type Version = unsafe extern "C" fn() -> Str;
type Create = unsafe extern "C" fn(*const Config) -> Handle;
type Destroy = unsafe extern "C" fn(Handle);
type Speakers = unsafe extern "C" fn(Handle) -> i32;
type Progress = unsafe extern "C" fn(*const f32, i32, f32, *mut c_void) -> i32;
type Generate = unsafe extern "C" fn(
    Handle,
    Str,
    *const Generation,
    Option<Progress>,
    *mut c_void,
) -> *const Generated;
type Release = unsafe extern "C" fn(*const Generated);

macro_rules! bind {
    ($library:expr, $name:literal, $signature:ty) => {{
        let symbol = $library.symbol($name)?;
        // SAFETY: Functions below match the corresponding C declarations of
        // the pinned runtime. Engine retains both images for every call.
        unsafe { std::mem::transmute::<*mut std::ffi::c_void, $signature>(symbol) }
    }};
}

#[path = "neural.pocket.rs"]
mod pocket;
pub(super) use pocket::VOICES as POCKET_VOICES;

/// What turns text into model input: phonemes, or text plus a reference clip.
enum Input {
    Lexicon(Lexicon),
    Pocket(Vec<pocket::Voice>),
}

pub(super) struct Engine {
    handle: Handle,
    runtime: Runtime,
    input: Input,
}

pub(super) struct Runtime {
    create: Create,
    speakers: Speakers,
    destroy: Destroy,
    generate: Generate,
    release: Release,
    // Fields drop in declaration order: close sherpa before its dependency.
    _sherpa: Library,
    _onnx: Library,
}

impl Runtime {
    pub(super) fn load(root: &Path) -> Result<Self> {
        let (sherpa, onnx) = super::super::pack::with_runtime(root, |onnx, sherpa| {
            let onnx = Library::open(onnx).ok()?;
            let sherpa = Library::open(sherpa).ok()?;
            Some((sherpa, onnx))
        })
        .ok_or(Unavailable)?;
        let version = bind!(sherpa, c"SherpaOnnxGetVersionStr", Version);
        // SAFETY: The version function has no inputs and returns a static C string.
        let value = unsafe { version() };
        if value.is_null() {
            return Err(Unavailable);
        }
        // SAFETY: Non-null static version remains valid while the image is open.
        let version = unsafe { CStr::from_ptr(value) };
        if !matches!(version.to_bytes(), b"2.0.4" | b"v2.0.4") {
            return Err(Unavailable);
        }
        let create = bind!(sherpa, c"SherpaOnnxCreateOfflineTts", Create);
        let destroy = bind!(sherpa, c"SherpaOnnxDestroyOfflineTts", Destroy);
        let speakers = bind!(sherpa, c"SherpaOnnxOfflineTtsNumSpeakers", Speakers);
        let generate = bind!(sherpa, c"SherpaOnnxOfflineTtsGenerateWithConfig", Generate);
        let release = bind!(
            sherpa,
            c"SherpaOnnxDestroyOfflineTtsGeneratedAudio",
            Release
        );
        Ok(Self {
            create,
            destroy,
            speakers,
            generate,
            release,
            _sherpa: sherpa,
            _onnx: onnx,
        })
    }
}

impl Engine {
    pub(super) fn load(root: &Path, pack: Pack) -> Result<Self> {
        super::super::pack::with_model(root, pack.name(), |directory| {
            Self::create(root, pack, directory).ok()
        })
        .ok_or(Unavailable)
    }
    fn create(root: &Path, pack: Pack, directory: &Path) -> Result<Self> {
        let mut config = Config {
            threads: 2,
            provider: c"cpu".as_ptr(),
            max_sentences: 1,
            silence_scale: 1.0,
            ..Config::default()
        };
        if pack == Pack::Pocket {
            let runtime = Runtime::load(root)?;
            let voices = pocket::voices(&runtime._sherpa, directory)?;
            let paths = pocket::Paths::new(directory)?;
            config.pocket = paths.config();
            // The clips are bigbud's speakers; the model itself reports one.
            return Self::start(runtime, &config, Input::Pocket(voices), 1);
        }
        let runtime = Runtime::load(root)?;
        let model = path_string(&directory.join(match pack {
            Pack::KittenMicro | Pack::KittenMini | Pack::KokoroFull => "model.onnx",
            _ => "model.int8.onnx",
        }))?;
        let voices = path_string(&directory.join("voices.bin"))?;
        let tokens = path_string(&directory.join("tokens.txt"))?;
        let lexicon = Lexicon::load(directory)?;
        if matches!(pack, Pack::Kokoro | Pack::KokoroFull) {
            config.kokoro = Kokoro {
                model: model.as_ptr(),
                voices: voices.as_ptr(),
                tokens: tokens.as_ptr(),
                length_scale: 1.0,
                ..Kokoro::default()
            };
        } else {
            config.kitten = Kitten {
                model: model.as_ptr(),
                voices: voices.as_ptr(),
                tokens: tokens.as_ptr(),
                length_scale: 1.0,
                ..Kitten::default()
            };
        }
        Self::start(runtime, &config, Input::Lexicon(lexicon), pack.speakers())
    }

    /// The caller keeps every string the configuration points to alive.
    fn start(runtime: Runtime, config: &Config, input: Input, speakers: i32) -> Result<Self> {
        // SAFETY: Creation synchronously copies the configuration strings;
        // the caller keeps all backing CStrings live until this returns.
        let handle = unsafe { (runtime.create)(config) };
        if handle.is_null() {
            return Err(Unavailable);
        }
        let engine = Self {
            handle,
            runtime,
            input,
        };
        // SAFETY: The engine owns a non-null, live instance from this image.
        if unsafe { (engine.runtime.speakers)(handle) } != speakers {
            return Err(Unavailable);
        }
        Ok(engine)
    }

    #[cfg(test)]
    pub(super) fn verify_dictionary(&self) {
        let Input::Lexicon(lexicon) = &self.input else {
            return;
        };
        for word in super::super::pronunciation::terms() {
            assert!(
                lexicon.resolves_without_spelling(word),
                "no dictionary pronunciation for {word}; fell back to spelling or failed"
            );
        }
    }

    pub(super) fn synthesize(
        &self,
        text: &str,
        sid: i32,
        speed: f32,
        mut consume: impl FnMut(&[f32]) -> Result<()>,
    ) -> Result<()> {
        let lexicon = match &self.input {
            Input::Lexicon(lexicon) => lexicon,
            Input::Pocket(_) => {
                for phrase in pocket::phrases(text) {
                    if let Some((samples, _)) = self.speak_text(&phrase, sid)? {
                        consume(&samples)?;
                    }
                }
                return Ok(());
            }
        };
        let phones = lexicon.encode(text)?;
        for part in super::lexicon::chunks(&phones) {
            let length = i32::try_from(part.len()).map_err(|_| Unavailable)?;
            let config = Generation {
                silence_scale: 1.0,
                speed,
                sid,
                phonemes: part.as_ptr(),
                lengths: &length,
                sentences: 1,
                ..Generation::default()
            };
            // Text is empty to avoid double conversion.
            consume(self.generate(c"", &config)?.samples()?)?;
        }
        Ok(())
    }

    /// Speaks one of `pocket::phrases`; there is no speed control. Also returns how many tries it took.
    pub(super) fn speak_text(&self, text: &str, index: i32) -> Result<Option<(Vec<f32>, usize)>> {
        let Input::Pocket(voices) = &self.input else {
            return Err(Unavailable);
        };
        let voice = usize::try_from(index)
            .ok()
            .and_then(|index| voices.get(index))
            .ok_or(Unavailable)?;
        let Some(input) = pocket::input(text)? else {
            return Ok(None);
        };
        let length = i32::try_from(voice.samples.len()).map_err(|_| Unavailable)?;
        pocket::bounded(text, voice, |extra| {
            let config = Generation {
                silence_scale: 1.0,
                speed: 1.0,
                reference_audio: voice.samples.as_ptr(),
                reference_audio_len: length,
                reference_sample_rate: voice.rate,
                num_steps: 5,
                extra: extra.as_ptr(),
                ..Generation::default()
            };
            Ok(self.generate(&input, &config)?.samples()?.to_vec())
        })
        .map(Some)
    }

    fn generate(&self, text: &CStr, config: &Generation) -> Result<Audio<'_>> {
        // SAFETY: Everything the caller's configuration points to remains live
        // for the synchronous call. No callback is installed; only the final
        // returned PCM is ever played.
        let raw = unsafe {
            (self.runtime.generate)(self.handle, text.as_ptr(), config, None, ptr::null_mut())
        };
        if raw.is_null() {
            return Err(Unavailable);
        }
        Ok(Audio { engine: self, raw })
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        // SAFETY: The sole owner destroys the instance before closing either library.
        unsafe { (self.runtime.destroy)(self.handle) };
    }
}

pub(super) struct Audio<'a> {
    engine: &'a Engine,
    raw: *const Generated,
}
impl Audio<'_> {
    pub(super) fn samples(&self) -> Result<&[f32]> {
        // SAFETY: generate returned a non-null owned audio object, released by Drop.
        let data = unsafe { &*self.raw };
        if data.rate != 24_000 || !(1..=24_000 * 60).contains(&data.count) || data.samples.is_null()
        {
            return Err(Unavailable);
        }
        // SAFETY: The verified C library owns count contiguous floats until
        // release. This slice cannot outlive the audio object or its engine.
        let samples = unsafe { std::slice::from_raw_parts(data.samples, data.count as usize) };
        if !samples.iter().all(|sample| sample.is_finite())
            || !samples.iter().any(|sample| sample.abs() > 0.00001)
        {
            return Err(Unavailable);
        }
        Ok(samples)
    }
}
impl Drop for Audio<'_> {
    fn drop(&mut self) {
        // SAFETY: Audio uniquely owns the result and borrows its live engine.
        unsafe { (self.engine.runtime.release)(self.raw) };
    }
}
