use std::collections::HashMap;
use std::sync::{Mutex, OnceLock, PoisonError};

static ACTIVE: OnceLock<Mutex<HashMap<[u8; 16], usize>>> = OnceLock::new();

fn active() -> &'static Mutex<HashMap<[u8; 16], usize>> {
    ACTIVE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn register(id: [u8; 16]) -> bool {
    let mut active = active().lock().unwrap_or_else(PoisonError::into_inner);
    let count = active.entry(id).or_default();
    let Some(next) = count.checked_add(1) else {
        return false;
    };
    *count = next;
    true
}

pub fn unregister(id: &[u8; 16]) {
    let mut active = active().lock().unwrap_or_else(PoisonError::into_inner);
    let remove = match active.get_mut(id) {
        Some(count) if *count > 1 => {
            *count -= 1;
            false
        }
        Some(_) => true,
        None => false,
    };
    if remove {
        active.remove(id);
    }
}

pub fn current() -> Vec<[u8; 16]> {
    active()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .keys()
        .copied()
        .collect()
}
