use serde_json::{Value, json};
use std::{marker::PhantomData, rc::Rc, sync::mpsc, time::Duration};
use windows::{
    Foundation::TypedEventHandler,
    Media::{
        Core::MediaSource,
        Playback::MediaPlayer,
        SpeechSynthesis::{SpeechSynthesizer, VoiceInformation},
    },
    Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    core::{HSTRING, IInspectable},
};

struct Apartment(PhantomData<Rc<()>>);

impl Apartment {
    fn initialize() -> Result<Self, String> {
        // SAFETY: The constant is a valid WinRT apartment type and this
        // initializes only the current thread, which owns this guard.
        unsafe { RoInitialize(RO_INIT_MULTITHREADED) }
            .map(|()| Self(PhantomData))
            .map_err(|error| error.to_string())
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: The non-Send guard guarantees this is the same thread that
        // successfully called RoInitialize above.
        unsafe { RoUninitialize() };
    }
}

pub(super) fn voices() -> Vec<Value> {
    let Ok(_apartment) = Apartment::initialize() else {
        return Vec::new();
    };
    let Ok(installed) = SpeechSynthesizer::AllVoices() else {
        return Vec::new();
    };
    let preferred = SpeechSynthesizer::DefaultVoice()
        .ok()
        .and_then(|v| v.Id().ok());
    let Ok(count) = installed.Size() else {
        return Vec::new();
    };
    (0..count)
        .filter_map(|index| installed.GetAt(index).ok())
        .filter_map(|voice| {
            let id = voice.Id().ok()?;
            Some(json!({
                "preferred": preferred.as_ref() == Some(&id),
                "id": id.to_string(),
                "name": voice.DisplayName().ok()?.to_string(),
                "language": voice.Language().ok()?.to_string(),
            }))
        })
        .collect()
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
    let _apartment = Apartment::initialize()?;
    let synthesizer = SpeechSynthesizer::new().map_err(|error| error.to_string())?;
    let installed = SpeechSynthesizer::AllVoices().map_err(|error| error.to_string())?;
    let id = voice_id.ok_or("Missing resolved Windows voice")?;
    let voice = (0..installed.Size().map_err(|error| error.to_string())?)
        .filter_map(|index| installed.GetAt(index).ok())
        .find(|candidate| candidate.Id().is_ok_and(|value| value.to_string() == id))
        .ok_or("No matching installed speech voice")?;
    synthesizer
        .SetVoice(&voice)
        .map_err(|error| error.to_string())?;
    let stream = synthesizer
        .SynthesizeTextToStreamAsync(&HSTRING::from(text))
        .map_err(|error| error.to_string())?
        .join()
        .map_err(|error| error.to_string())?;

    let content_type = stream.ContentType().map_err(|error| error.to_string())?;
    let source =
        MediaSource::CreateFromStream(&stream, &content_type).map_err(|error| error.to_string())?;
    let player = MediaPlayer::new().map_err(|error| error.to_string())?;
    player
        .SetSource(&source)
        .map_err(|error| error.to_string())?;
    player
        .PlaybackSession()
        .map_err(|error| error.to_string())?
        .SetPlaybackRate(rate as f64)
        .map_err(|error| error.to_string())?;

    let (ended_tx, ended_rx) = mpsc::channel();
    let handler = TypedEventHandler::<MediaPlayer, IInspectable>::new(move |_, _| {
        let _ = ended_tx.send(());
        Ok(())
    });
    let event = player
        .MediaEnded(&handler)
        .map_err(|error| error.to_string())?;
    player.Play().map_err(|error| error.to_string())?;
    let result = ended_rx
        .recv_timeout(Duration::from_secs(120))
        .map_err(|error| format!("Windows speech playback did not complete: {error}"));
    let _ = player.RemoveMediaEnded(event);
    player.Pause().ok();
    stream.Close().ok();
    result
}
