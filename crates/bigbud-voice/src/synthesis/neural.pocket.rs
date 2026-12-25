//! Pocket TTS takes text and a short reference clip instead of phonemes.
//! It decides for itself when to stop and often does not on short phrases, so
//! every request is bounded by its text length and a runaway is never played.
use super::{Library, Result, Str, Unavailable, path_string};
use std::{
    ffi::{CString, c_char},
    fs,
    path::Path,
};

const FILES: [&str; 7] = [
    "lm_flow.int8.onnx",
    "lm_main.int8.onnx",
    "encoder.onnx",
    "decoder.int8.onnx",
    "text_conditioner.onnx",
    "vocab.json",
    "token_scores.json",
];
// Levels each clip's speech to the first voice. Indexes match the pinned
// voice-N.wav files and saved preferences, so never reorder them.
const GAINS: [f32; 2] = [1.0, 3.0];
pub(in super::super) const VOICES: i32 = GAINS.len() as i32;
const PEAK: f32 = 0.95;
const SEEDS: [i32; 3] = [42, 43, 44];
const FRAME_SAMPLES: usize = 1920;
const MAX_FRAMES: usize = 500;
// Longer than any phrase. The engine otherwise splits at punctuation and limits
// each piece alone, so a short last piece could run away below the phrase limit.
const WHOLE: usize = 100_000;
// The model has a fixed number of positions, shared by the clip, the text's
// tokens and the generated frames. Passing it aborts the whole process, so the
// text must leave room for the longest output. Measured on macOS and Linux.
const POSITIONS: usize = 1_000;
const CLIP_POSITIONS: usize = 13;
// The engine can add a leading space, a final dot and a longer first capital.
const ADDED_TOKENS: usize = 3;
const SPARE_POSITIONS: usize = 24;
const MAX_TOKENS: usize = POSITIONS - CLIP_POSITIONS - ADDED_TOKENS - MAX_FRAMES - SPARE_POSITIONS;

#[repr(C)]
pub(super) struct Config {
    lm_flow: Str,
    lm_main: Str,
    encoder: Str,
    decoder: Str,
    text_conditioner: Str,
    vocab_json: Str,
    token_scores_json: Str,
    voice_embedding_cache_capacity: i32,
}

impl Default for Config {
    fn default() -> Self {
        Self::new([std::ptr::null(); 7], 0)
    }
}

impl Config {
    fn new(paths: [Str; 7], voice_embedding_cache_capacity: i32) -> Self {
        let [
            lm_flow,
            lm_main,
            encoder,
            decoder,
            text_conditioner,
            vocab_json,
            token_scores_json,
        ] = paths;
        Self {
            lm_flow,
            lm_main,
            encoder,
            decoder,
            text_conditioner,
            vocab_json,
            token_scores_json,
            voice_embedding_cache_capacity,
        }
    }
}

/// Owns the path strings a configuration points to until the engine exists.
pub(super) struct Paths([CString; 7]);

impl Paths {
    pub(super) fn new(directory: &Path) -> Result<Self> {
        let paths = FILES
            .iter()
            .map(|name| path_string(&directory.join(name)))
            .collect::<Result<Vec<_>>>()?;
        paths.try_into().map(Self).map_err(|_| Unavailable)
    }
    pub(super) fn config(&self) -> Config {
        // A zero capacity would re-encode the reference clip for every phrase.
        Config::new(self.0.each_ref().map(|path| path.as_ptr()), VOICES)
    }
}

pub(super) struct Voice {
    pub(super) samples: Vec<f32>,
    pub(super) rate: i32,
    gain: f32,
}

#[repr(C)]
struct Wave {
    samples: *const f32,
    rate: i32,
    count: i32,
}
type ReadWave = unsafe extern "C" fn(*const c_char, i32) -> *const Wave;
type FreeWave = unsafe extern "C" fn(*const Wave);

pub(super) fn voices(sherpa: &Library, directory: &Path) -> Result<Vec<Voice>> {
    // Bound here so that a missing symbol cannot affect the other packs.
    let read = bind!(sherpa, c"SherpaOnnxReadWaveFromBinaryData", ReadWave);
    let free = bind!(sherpa, c"SherpaOnnxFreeWave", FreeWave);
    GAINS
        .iter()
        .enumerate()
        .map(|(index, &gain)| {
            let data =
                fs::read(directory.join(format!("voice-{index}.wav"))).map_err(|_| Unavailable)?;
            let length = i32::try_from(data.len()).map_err(|_| Unavailable)?;
            // SAFETY: The buffer outlives this synchronous decode of its exact length.
            let raw = unsafe { read(data.as_ptr().cast(), length) };
            if raw.is_null() {
                return Err(Unavailable);
            }
            // SAFETY: A non-null result is a live wave owned by this call.
            let wave = unsafe { &*raw };
            let voice = match usize::try_from(wave.count) {
                Ok(count) if count > 0 && wave.rate > 0 && !wave.samples.is_null() => Ok(Voice {
                    // SAFETY: The library owns count contiguous floats until it is freed below.
                    samples: unsafe { std::slice::from_raw_parts(wave.samples, count) }.to_vec(),
                    rate: wave.rate,
                    gain,
                }),
                _ => Err(Unavailable),
            };
            // SAFETY: Freed exactly once, after the samples were copied.
            unsafe { free(raw) };
            voice
        })
        .collect()
}

/// Says the dots inside versions, file names and abbreviations. The engine ends
/// a sentence at every dot, so "2.0.4" would become three very short ones.
pub(super) fn spoken(text: &str) -> String {
    let characters: Vec<char> = text.chars().collect();
    let at = |index: Option<usize>| index.and_then(|index| characters.get(index)).copied();
    let letter = |index| at(index).is_some_and(char::is_alphabetic);
    let word = |index| at(index).is_some_and(char::is_alphanumeric);
    let mut result = String::with_capacity(text.len());
    for (index, &character) in characters.iter().enumerate() {
        let (before, after) = (index.checked_sub(1), Some(index + 1));
        if character != '.' || !word(after) || at(before) == Some('.') {
            result.push(character);
            continue;
        }
        let digit = |index| at(index).is_some_and(|c| c.is_ascii_digit());
        let initials = letter(before)
            && letter(after)
            && !word(index.checked_sub(2))
            && !word(Some(index + 2));
        // A missing space between sentences, as in "done.Next" or "2024.The".
        let sentence = at(after).is_some_and(char::is_uppercase)
            && (at(before).is_some_and(char::is_lowercase)
                || at(Some(index + 2)).is_some_and(char::is_lowercase));
        result.push_str(if digit(after) && (digit(before) || !word(before)) {
            " point "
        } else if initials {
            " "
        } else if sentence {
            ". "
        } else {
            " dot "
        });
    }
    result
}

/// The text as the engine should say it, split at spaces only where one phrase
/// would be refused: an error ends the whole reply, not just that phrase.
pub(super) fn phrases(text: &str) -> Vec<String> {
    let text = spoken(&super::super::super::pronunciation::expand(text));
    let mut phrases = vec![String::new()];
    let mut used = 0;
    for word in text.split_inclusive(' ') {
        let cost = token_bound(word);
        if used > 0 && used + cost > MAX_TOKENS {
            phrases.push(String::new());
            used = 0;
        }
        used += cost;
        if let Some(phrase) = phrases.last_mut() {
            phrase.push_str(word);
        }
    }
    phrases
}

/// The most tokens the text can become, give or take the three that the engine
/// adds around it. Anything outside the vocabulary costs one token per byte, so
/// only the byte length is a safe bound. The engine also puts a space after each
/// sentence mark. A space before a capital is free, because the vocabulary joins
/// the two (except for Q); spelled-out acronyms would otherwise count double.
fn token_bound(text: &str) -> usize {
    let mut characters = text.chars().peekable();
    let mut total = 0;
    while let Some(character) = characters.next() {
        total += match character {
            ' ' if characters
                .peek()
                .is_some_and(|next| next.is_ascii_uppercase() && *next != 'Q') =>
            {
                0
            }
            '.' | '!' | '?' | '。' | '！' | '？' => character.len_utf8() + 1,
            _ => character.len_utf8(),
        };
    }
    total
}

/// Punctuation alone has nothing to say, as with the dictionary voices. Text
/// that could overflow the model is an error, and must never reach the engine.
pub(super) fn input(text: &str) -> Result<Option<CString>> {
    if !text.chars().any(char::is_alphanumeric) {
        return Ok(None);
    }
    if token_bound(text) > MAX_TOKENS {
        return Err(Unavailable);
    }
    CString::new(text).map(Some).map_err(|_| Unavailable)
}

/// Two seconds plus a slow six characters per second, in 80 ms frames. A digit
/// is written once but spoken as a word.
fn frame_limit(text: &str) -> usize {
    let characters: usize = text
        .chars()
        .map(|c| if c.is_numeric() { 5 } else { 1 })
        .sum();
    (25 + (characters * 25).div_ceil(12)).min(MAX_FRAMES)
}

/// Generates with each seed in turn until one result ends by itself. Returns
/// how many tries it took; runaway audio is dropped rather than played.
pub(super) fn bounded(
    text: &str,
    voice: &Voice,
    mut generate: impl FnMut(&CString) -> Result<Vec<f32>>,
) -> Result<(Vec<f32>, usize)> {
    let limit = frame_limit(text);
    for (index, seed) in SEEDS.iter().enumerate() {
        let extra = CString::new(format!(
            r#"{{"seed":{seed},"max_frames":{limit},"min_char_in_sentence":{WHOLE},"max_char_in_sentence":{WHOLE}}}"#
        ))
        .map_err(|_| Unavailable)?;
        let mut samples = generate(&extra)?;
        if samples.len() < limit * FRAME_SAMPLES {
            level(&mut samples, voice.gain);
            return Ok((samples, index + 1));
        }
    }
    Err(Unavailable)
}

fn level(samples: &mut [f32], gain: f32) {
    let peak = samples
        .iter()
        .fold(0.0_f32, |peak, sample| peak.max(sample.abs()));
    let gain = if peak * gain > PEAK {
        PEAK / peak
    } else {
        gain
    };
    for sample in samples {
        *sample *= gain;
    }
}

#[cfg(test)]
#[path = "neural.pocket.test.rs"]
mod tests;
