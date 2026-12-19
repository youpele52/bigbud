use objc2_avf_audio::{
    AVSpeechBoundary, AVSpeechSynthesisVoice, AVSpeechSynthesisVoiceTraits, AVSpeechSynthesizer,
    AVSpeechUtterance,
};
use objc2_foundation::{NSArray, NSDate, NSRunLoop, NSString};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

fn system_voices() -> objc2::rc::Retained<NSArray<AVSpeechSynthesisVoice>> {
    // SAFETY: AVSpeechSynthesisVoice returns a retained immutable snapshot of
    // available voices; access and use remain on this calling thread.
    unsafe { AVSpeechSynthesisVoice::speechVoices() }
}

fn identifier(voice: &AVSpeechSynthesisVoice) -> String {
    // SAFETY: The voice is retained and these non-atomic properties are only
    // read on the same thread that obtained the voice.
    unsafe { voice.identifier().to_string() }
}

fn name(voice: &AVSpeechSynthesisVoice) -> String {
    // SAFETY: The voice is retained and these non-atomic properties are only
    // read on the same thread that obtained the voice.
    unsafe { voice.name().to_string() }
}

fn language(voice: &AVSpeechSynthesisVoice) -> String {
    // SAFETY: The voice is retained and these non-atomic properties are only
    // read on the same thread that obtained the voice.
    unsafe { voice.language().to_string() }
}

fn eligible(voice: &AVSpeechSynthesisVoice) -> bool {
    let id = identifier(voice);
    let display_name = name(voice);
    // SAFETY: Voice traits are queried on the same thread as the retained voice.
    let traits = unsafe { voice.voiceTraits() };
    id.starts_with("com.apple.voice.")
        && !id.to_ascii_lowercase().contains("personal")
        && !display_name.to_ascii_lowercase().contains("personal")
        && !traits.contains(AVSpeechSynthesisVoiceTraits::IsPersonalVoice)
        && !traits.contains(AVSpeechSynthesisVoiceTraits::IsNoveltyVoice)
}

pub(super) fn voices() -> Vec<Value> {
    let available = system_voices();
    let mut result = Vec::with_capacity(available.count());
    for index in 0..available.count() {
        let voice = available.objectAtIndex(index);
        if eligible(&voice) {
            result.push(json!({
                "id": identifier(&voice),
                "name": name(&voice),
                "language": language(&voice),
            }));
        }
    }
    result
}

pub(super) fn speak(
    voice_id: Option<&str>,
    _language: &str,
    text: &str,
    rate: f32,
) -> Result<(), String> {
    if text.is_empty() || text.contains('\0') {
        return Err("Speech text is empty or invalid".to_owned());
    }
    let available = system_voices();
    let id = voice_id.ok_or("Missing resolved Apple voice")?;
    let selected = (0..available.count())
        .map(|index| available.objectAtIndex(index))
        .find(|voice| eligible(voice) && identifier(voice) == id)
        .ok_or("Requested installed Apple voice is unavailable")?;

    let utterance = {
        // SAFETY: `text` is valid UTF-8 copied into an owned NSString, and the
        // returned retained utterance owns the copied speech string.
        unsafe { AVSpeechUtterance::speechUtteranceWithString(&NSString::from_str(text)) }
    };
    // SAFETY: Both retained Objective-C objects are valid and remain on this
    // thread for the entire synthesis operation.
    unsafe {
        utterance.setVoice(Some(&selected));
        utterance.setRate((0.5 * rate).clamp(0.25, 1.0));
    }
    // SAFETY: AVSpeechSynthesizer's initializer is valid on this thread; the
    // returned retained object is kept alive through completion.
    let synthesizer = unsafe { AVSpeechSynthesizer::new() };
    // SAFETY: The utterance is fully initialized, retained, and never mutated
    // while the synthesizer uses it.
    unsafe { synthesizer.speakUtterance(&utterance) };

    // AVSpeechSynthesizer advances on the calling thread's run loop. Keep it
    // serviced until speaking has started and then reports completion.
    let run_loop = NSRunLoop::currentRunLoop();
    let start_deadline = Instant::now() + Duration::from_secs(5);
    let completion_deadline = Instant::now() + Duration::from_secs(120);
    let mut started = false;
    loop {
        run_loop.runUntilDate(&NSDate::dateWithTimeIntervalSinceNow(0.02));
        // SAFETY: This non-atomic state query is performed on the synthesizer's
        // owning thread while its run loop is actively serviced.
        let speaking = unsafe { synthesizer.isSpeaking() };
        if speaking {
            started = true;
        } else if started {
            return Ok(());
        }
        if !started && Instant::now() >= start_deadline {
            return Err("Apple speech synthesis did not start".to_owned());
        }
        if Instant::now() >= completion_deadline {
            // SAFETY: Immediate stop is invoked on the synthesizer's owning
            // thread to avoid leaving native playback active after timeout.
            unsafe { synthesizer.stopSpeakingAtBoundary(AVSpeechBoundary::Immediate) };
            return Err("Apple speech synthesis did not complete".to_owned());
        }
    }
}

#[cfg(test)]
#[path = "platform.macos.test.rs"]
mod tests;
