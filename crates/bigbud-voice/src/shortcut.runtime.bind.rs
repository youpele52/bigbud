use super::*;

pub(super) fn bind(
    state: &mut State,
    manager: &mut Option<global_hotkey::GlobalHotKeyManager>,
    value: &Value,
    output: &mut impl io::Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let binding = match protocol::parse_binding(value) {
        Ok(binding) => binding,
        Err(error) => return reject(state, value, error, output),
    };
    if binding.generation <= state.last_generation || state.pending.is_some() {
        return reject_reason(state, binding.generation, "unavailable", output);
    }
    if binding.activation == Activation::Hold && !backend::supports_hold(&binding) {
        return reject_reason(state, binding.generation, "unsupported", output);
    }
    if manager.is_none() {
        match backend::manager() {
            Ok(created) => *manager = Some(created),
            Err(reason) => return reject_reason(state, binding.generation, reason, output),
        }
    }
    let Some(manager) = manager.as_ref() else {
        return reject_reason(state, binding.generation, "unavailable", output);
    };
    let same = state
        .active
        .as_ref()
        .is_some_and(|active| active.hotkey == binding.hotkey);
    let registered_separately = !same;
    if registered_separately && let Err(error) = manager.register(binding.hotkey) {
        let reason = match error {
            global_hotkey::Error::AlreadyRegistered(_) => "conflict",
            _ => "unavailable",
        };
        return reject_reason(state, binding.generation, reason, output);
    }
    state.pending = Some(Pending {
        binding: binding.clone(),
        registered_separately,
    });
    state.last_generation = binding.generation;
    write_message(
        state,
        output,
        json!({"type":"bound","generation":binding.generation}),
    )
}

pub(super) fn arm_local(
    state: &mut State,
    value: &Value,
    output: &mut impl io::Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let binding = match protocol::parse_binding(value) {
        Ok(binding) => binding,
        Err(error) => return reject(state, value, error, output),
    };
    if binding.generation <= state.last_generation || state.pending.is_some() {
        return reject_reason(state, binding.generation, "unavailable", output);
    }
    if binding.activation != Activation::Hold || !backend::supports_hold(&binding) {
        return reject_reason(state, binding.generation, "unsupported", output);
    }
    state.last_generation = binding.generation;
    state.local = Some(binding.clone());
    state.observation = None;
    write_message(
        state,
        output,
        json!({"type":"local-armed","generation":binding.generation}),
    )
}
