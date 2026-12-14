fn main() -> Result<(), Box<dyn std::error::Error>> {
    transcribe_cpp::disable_logging();
    transcribe_cpp::init_backends_default()?;
    bigbud_voice::service::run_stdio()
}
