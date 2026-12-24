use super::*;
use std::{
    os::windows::io::AsRawHandle,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::System::IO::CancelSynchronousIo;

// A named pipe has no half-close. Either stdio EOF or loss of the host ends this
// attachment (not the PTY). Own both pumps so even blocked stdio can be cancelled.
pub fn run_proxy<R: Read + Send + 'static, W: Write + Send + 'static>(
    mut input: R,
    mut output: W,
    path: &Path,
) -> io::Result<()> {
    let pipe = windows::connect(path)?;
    let mut reader = pipe.try_clone()?;
    let mut writer = pipe.try_clone()?;
    writer.set_write_timeout(Some(Duration::from_secs(5)))?;
    let (done, finished) = mpsc::sync_channel(2);
    let outgoing = done.clone();
    let from_host = thread::Builder::new()
        .name("terminal-proxy-output".into())
        .spawn(move || {
            let result = forward_socket_to_output(&mut reader, &mut output);
            let _owner_gone = outgoing.send(result);
        })?;
    let to_host = thread::Builder::new()
        .name("terminal-proxy-input".into())
        .spawn(move || {
            let result = io::copy(&mut input, &mut writer).map(|_| ());
            let _owner_gone = done.send(result);
        });
    let mut pumps = vec![from_host];
    let result = match to_host {
        Ok(worker) => {
            pumps.push(worker);
            finished
                .recv()
                .map_err(|_| io::Error::other("terminal proxy pumps lost"))
                .and_then(|r| r)
        }
        Err(error) => Err(error),
    };
    let shutdown = pipe.shutdown(std::net::Shutdown::Both);
    let deadline = Instant::now() + Duration::from_secs(1);
    while pumps.iter().any(|pump| !pump.is_finished()) {
        for pump in &pumps {
            if !pump.is_finished() {
                // SAFETY: JoinHandle owns this live thread handle. A pump can race the
                // request into another synchronous read/write, so retry until settled.
                unsafe {
                    CancelSynchronousIo(pump.as_raw_handle());
                }
            }
        }
        if Instant::now() >= deadline {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "terminal proxy shutdown incomplete",
            ));
        }
        thread::sleep(Duration::from_millis(10));
    }
    for pump in pumps {
        pump.join()
            .map_err(|_| io::Error::other("terminal proxy pump panicked"))?;
    }
    result.and(shutdown)
}
