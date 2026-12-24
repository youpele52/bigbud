use std::io::{Read, Write};

const MAX_BYTES: usize = 64 * 1024;
const READY: i32 = 1;
const SECURE: i32 = -1;
const MODIFIERS: i32 = -2;
const PERMISSION: i32 = -3;
const CLIPBOARD: i32 = -4;
const PARTIAL: i32 = -5;
const BLOCKED: i32 = -6;
const TOO_LONG: i32 = -7;

trait Target {
    fn capture(&self) -> i32;
    fn watch(&self) -> i32;
    fn wait_input(&self, ms: u32) -> i32;
    fn check(&self) -> i32;
    fn stage(&self, text: &str) -> i32;
    fn post(&self) -> i32;
    fn settle(&self) -> bool;
    fn restore(&self) -> bool;
}

fn frame(mut input: impl Read) -> Option<String> {
    let mut header = [0; 4];
    input.read_exact(&mut header).ok()?;
    let length = u32::from_be_bytes(header) as usize;
    if !(1..=MAX_BYTES).contains(&length) {
        return None;
    }
    let mut bytes = vec![0; length];
    input.read_exact(&mut bytes).ok()?;
    let text = String::from_utf8(bytes).ok()?;
    if text.trim().is_empty() || text.contains('\0') {
        return None;
    }
    Some(text)
}

fn deliver(target: &impl Target, text: &str) -> &'static str {
    // Hold ends when V is released, often before the user releases Option.
    let started = std::time::Instant::now();
    for attempt in 0..=150 {
        match target.check() {
            READY => break,
            SECURE => return "secure",
            PERMISSION => return "permission",
            MODIFIERS if attempt == 150 || started.elapsed().as_millis() >= 1500 => {
                return "modifiers";
            }
            MODIFIERS if target.wait_input(10) == 0 => continue,
            _ => return "lost",
        }
    }
    // The owner holds stdin open until the transaction finishes. EOF means cancellation.
    if target.wait_input(0) != 0 {
        return "lost";
    }
    let staged = target.stage(text);
    let result = if staged != READY {
        staged
    } else {
        match target.check() {
            READY if target.wait_input(0) == 0 => target.post(),
            READY => 0,
            failure => failure,
        }
    };
    let consumed = result == READY && target.settle();
    let restored = target.restore();
    if result == SECURE && !restored {
        "secure-restore-failed"
    } else if result == SECURE {
        "secure"
    } else if !restored {
        "restore-failed"
    } else if consumed {
        "posted"
    } else {
        match result {
            READY | PARTIAL => "uncertain",
            MODIFIERS => "modifiers",
            PERMISSION => "permission",
            CLIPBOARD => "clipboard",
            BLOCKED => "blocked",
            TOO_LONG => "too-long",
            _ => "lost",
        }
    }
}

fn run(target: &impl Target, input: impl Read, mut output: impl Write) -> &'static str {
    match target.capture() {
        READY => (),
        SECURE => return "secure",
        PERMISSION => return "permission",
        _ => return "unavailable",
    }
    if writeln!(output, "ready-v2")
        .and_then(|()| output.flush())
        .is_err()
    {
        return "lost";
    }
    loop {
        match target.wait_input(250) {
            1 => break,
            0 => match target.watch() {
                READY => (),
                SECURE => return "secure",
                _ => return "lost",
            },
            _ => return "lost",
        }
    }
    match frame(input) {
        Some(text) => deliver(target, &text),
        None => "lost",
    }
}

#[cfg(not(test))]
#[path = "delivery.native.rs"]
mod native;
#[cfg(test)]
#[path = "delivery.test.rs"]
mod tests;
