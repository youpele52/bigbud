use super::{platform, text};

#[path = "service.request.rs"]
mod request;
#[path = "service.stdio.rs"]
mod stdio;

pub fn run_stdio() -> Result<(), Box<dyn std::error::Error>> {
    stdio::run()
}
