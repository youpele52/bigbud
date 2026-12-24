use super::*;

#[cfg(unix)]
pub fn run_proxy<R: Read + Send, W: Write>(
    input: R,
    output: W,
    socket_path: &Path,
) -> io::Result<()> {
    forward_authenticated_proxy(input, output, Stream::connect(socket_path)?)
}

/// The caller has already authenticated this exact connected socket.
#[cfg(unix)]
pub(crate) fn forward_authenticated_proxy<R: Read + Send, W: Write>(
    mut input: R,
    mut output: W,
    mut socket: Stream,
) -> io::Result<()> {
    let mut socket_writer = socket.try_clone()?;
    std::thread::scope(|scope| {
        let input_thread = scope.spawn(move || {
            let result = io::copy(&mut input, &mut socket_writer);
            let _ = socket_writer.shutdown(std::net::Shutdown::Write);
            result
        });
        forward_socket_to_output(&mut socket, &mut output)?;
        input_thread
            .join()
            .map_err(|_| io::Error::other("proxy input thread panicked"))??;
        Ok(())
    })
}

#[allow(clippy::indexing_slicing)]
fn forward_socket_to_output<R: Read, W: Write>(reader: &mut R, writer: &mut W) -> io::Result<()> {
    let mut buffer = [0; 16 * 1024];
    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            return Ok(());
        }
        writer.write_all(&buffer[..read])?;
        writer.flush()?;
    }
}

#[cfg(windows)]
#[path = "proxy.windows.rs"]
mod pipe_proxy;
#[cfg(windows)]
pub use pipe_proxy::run_proxy;
