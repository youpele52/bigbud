#[path = "shortcut.backend.rs"]
mod backend;
#[path = "shortcut.protocol.rs"]
mod protocol;
#[path = "shortcut.runtime.rs"]
mod runtime;

pub fn run_stdio() -> Result<(), Box<dyn std::error::Error>> {
    runtime::run()
}
