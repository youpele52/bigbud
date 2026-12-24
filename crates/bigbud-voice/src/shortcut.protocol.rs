use global_hotkey::hotkey::{Code, HotKey, Modifiers};
use serde_json::Value;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Activation {
    Hold,
    Toggle,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Binding {
    pub generation: u64,
    pub key: String,
    pub alt: bool,
    pub control: bool,
    pub shift: bool,
    pub meta: bool,
    pub activation: Activation,
    pub hotkey: HotKey,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ParseError {
    Invalid,
    Reserved,
    Unsupported,
}

pub(super) fn parse_binding(value: &Value) -> Result<Binding, ParseError> {
    let generation = value
        .get("generation")
        .and_then(Value::as_u64)
        .filter(|generation| *generation > 0)
        .ok_or(ParseError::Invalid)?;
    let key = value
        .get("key")
        .and_then(Value::as_str)
        .filter(|key| valid_key(key))
        .ok_or(ParseError::Invalid)?
        .to_owned();
    let alt = bool_field(value, "alt")?;
    let control = bool_field(value, "control")?;
    let shift = bool_field(value, "shift")?;
    let meta = bool_field(value, "meta")?;
    let activation = match value.get("activation").and_then(Value::as_str) {
        Some("hold") => Activation::Hold,
        Some("toggle") => Activation::Toggle,
        _ => return Err(ParseError::Invalid),
    };
    if !(alt || control || shift || meta) {
        return Err(ParseError::Reserved);
    }
    if reserved(&key, alt, control, shift, meta) {
        return Err(ParseError::Reserved);
    }
    let code = to_code(&key).ok_or(ParseError::Unsupported)?;
    let mut modifiers = Modifiers::empty();
    if alt {
        modifiers |= Modifiers::ALT;
    }
    if control {
        modifiers |= Modifiers::CONTROL;
    }
    if shift {
        modifiers |= Modifiers::SHIFT;
    }
    if meta {
        modifiers |= Modifiers::META;
    }
    Ok(Binding {
        generation,
        key,
        alt,
        control,
        shift,
        meta,
        activation,
        hotkey: HotKey::new(Some(modifiers), code),
    })
}

fn bool_field(value: &Value, field: &str) -> Result<bool, ParseError> {
    value
        .get(field)
        .and_then(Value::as_bool)
        .ok_or(ParseError::Invalid)
}

fn valid_key(key: &str) -> bool {
    matches!(key, "Space")
        || (key.len() == 1 && key.as_bytes().first().is_some_and(u8::is_ascii_uppercase))
        || (key.len() == 1 && key.as_bytes().first().is_some_and(u8::is_ascii_digit))
        || key
            .strip_prefix('F')
            .and_then(|number| number.parse::<u8>().ok())
            .is_some_and(|number| (1..=24).contains(&number) && key == format!("F{number}"))
}

fn reserved(key: &str, alt: bool, control: bool, shift: bool, meta: bool) -> bool {
    // Avoid common OS/app-switching and text-editing chords instead of claiming them.
    let mac = cfg!(target_os = "macos");
    (alt && key == "F4")
        || (mac && meta && !alt && !control && !shift && matches!(key, "Q" | "W" | "H" | "M"))
}

fn to_code(key: &str) -> Option<Code> {
    match key {
        "Space" => Some(Code::Space),
        "0" => Some(Code::Digit0),
        "1" => Some(Code::Digit1),
        "2" => Some(Code::Digit2),
        "3" => Some(Code::Digit3),
        "4" => Some(Code::Digit4),
        "5" => Some(Code::Digit5),
        "6" => Some(Code::Digit6),
        "7" => Some(Code::Digit7),
        "8" => Some(Code::Digit8),
        "9" => Some(Code::Digit9),
        "A" => Some(Code::KeyA),
        "B" => Some(Code::KeyB),
        "C" => Some(Code::KeyC),
        "D" => Some(Code::KeyD),
        "E" => Some(Code::KeyE),
        "F" => Some(Code::KeyF),
        "G" => Some(Code::KeyG),
        "H" => Some(Code::KeyH),
        "I" => Some(Code::KeyI),
        "J" => Some(Code::KeyJ),
        "K" => Some(Code::KeyK),
        "L" => Some(Code::KeyL),
        "M" => Some(Code::KeyM),
        "N" => Some(Code::KeyN),
        "O" => Some(Code::KeyO),
        "P" => Some(Code::KeyP),
        "Q" => Some(Code::KeyQ),
        "R" => Some(Code::KeyR),
        "S" => Some(Code::KeyS),
        "T" => Some(Code::KeyT),
        "U" => Some(Code::KeyU),
        "V" => Some(Code::KeyV),
        "W" => Some(Code::KeyW),
        "X" => Some(Code::KeyX),
        "Y" => Some(Code::KeyY),
        "Z" => Some(Code::KeyZ),
        "F1" => Some(Code::F1),
        "F2" => Some(Code::F2),
        "F3" => Some(Code::F3),
        "F4" => Some(Code::F4),
        "F5" => Some(Code::F5),
        "F6" => Some(Code::F6),
        "F7" => Some(Code::F7),
        "F8" => Some(Code::F8),
        "F9" => Some(Code::F9),
        "F10" => Some(Code::F10),
        "F11" => Some(Code::F11),
        "F12" => Some(Code::F12),
        "F13" => Some(Code::F13),
        "F14" => Some(Code::F14),
        "F15" => Some(Code::F15),
        "F16" => Some(Code::F16),
        "F17" => Some(Code::F17),
        "F18" => Some(Code::F18),
        "F19" => Some(Code::F19),
        "F20" => Some(Code::F20),
        "F21" => Some(Code::F21),
        "F22" => Some(Code::F22),
        "F23" => Some(Code::F23),
        "F24" => Some(Code::F24),
        _ => None,
    }
}

#[cfg(test)]
#[path = "shortcut.protocol.test.rs"]
mod tests;
