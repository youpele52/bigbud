use serde_json::Value;

pub(super) fn voices() -> Vec<Value> {
    Vec::new()
}

pub(super) fn speak(
    _voice: Option<&str>,
    _language: &str,
    _text: &str,
    _rate: f32,
) -> Result<(), String> {
    Err("Platform speech synthesis is unavailable".to_owned())
}
