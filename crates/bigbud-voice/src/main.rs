fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--shortcuts")) {
        return bigbud_voice::shortcut::run_stdio();
    }
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--tts")) {
        return bigbud_voice::synthesis::run_stdio();
    }
    transcribe_cpp::disable_logging();
    transcribe_cpp::init_backends_default()?;
    bigbud_voice::service::run_stdio()
}
