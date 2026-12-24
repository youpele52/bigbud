use super::{Activation, ParseError, parse_binding};
use serde_json::json;

#[test]
fn parses_only_structured_keys_and_modifiers() {
    let binding = parse_binding(&json!({
        "generation": 3,
        "key": "V",
        "alt": true,
        "control": false,
        "shift": false,
        "meta": false,
        "activation": "hold"
    }));
    assert!(
        matches!(binding, Ok(binding) if binding.generation == 3 && binding.activation == Activation::Hold)
    );
}

#[test]
fn rejects_malformed_or_ambiguous_binding_fields() {
    for value in [
        json!({"generation":0,"key":"A","alt":true,"control":false,"shift":false,"meta":false,"activation":"hold"}),
        json!({"generation":1,"key":"a","alt":true,"control":false,"shift":false,"meta":false,"activation":"hold"}),
        json!({"generation":1,"key":"F25","alt":true,"control":false,"shift":false,"meta":false,"activation":"hold"}),
        json!({"generation":1,"key":"A","alt":true,"control":false,"shift":false,"activation":"hold"}),
        json!({"generation":1,"key":"A","alt":false,"control":false,"shift":false,"meta":false,"activation":"hold"}),
    ] {
        assert!(matches!(
            parse_binding(&value),
            Err(ParseError::Invalid | ParseError::Reserved)
        ));
    }
}

#[test]
fn rejects_os_switching_chords_but_keeps_approved_option_v() {
    let reserved = json!({"generation":1,"key":"F4","alt":true,"control":false,"shift":false,"meta":false,"activation":"toggle"});
    assert_eq!(parse_binding(&reserved), Err(ParseError::Reserved));

    let voice = json!({"generation":2,"key":"V","alt":true,"control":false,"shift":false,"meta":false,"activation":"hold"});
    assert!(parse_binding(&voice).is_ok());
}
