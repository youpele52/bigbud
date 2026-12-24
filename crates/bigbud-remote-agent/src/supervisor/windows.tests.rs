use super::*;
use std::{
    io::{Read, Write},
    net::Shutdown,
};

fn path() -> PathBuf {
    PathBuf::from(format!(
        r"\\.\pipe\bigbud-terminal-{:064x}",
        std::process::id()
    ))
}

#[test]
fn rejects_remote_or_malformed_names() {
    for value in [
        r"\\server\pipe\bigbud-terminal-",
        r"\\.\pipe\other-",
        r"\\.\pipe\bigbud-terminal-x",
    ] {
        assert!(name(Path::new(&format!("{value}{}", "0".repeat(64)))).is_err());
    }
    assert!(name(Path::new(r"\\.\pipe\bigbud-terminal-abcd")).is_err());
}

#[test]
#[allow(clippy::panic_in_result_fn)]
fn authenticated_reconnect_and_bounded_stream_shutdown() -> io::Result<()> {
    let path = path();
    let mut listener = Listener::bind(&path)?;
    assert!(Listener::bind(&path).is_err());
    let expected = std::env::current_exe()?;
    let wrong = expected
        .parent()
        .ok_or_else(|| io::Error::other("missing parent"))?;
    for _ in 0..2 {
        let mut client = connect(&path)?;
        let mut server = listener.accept()?;
        client.write_all(b"hello")?;
        let mut data = [0; 5];
        server.set_read_timeout(Some(Duration::from_secs(1)))?;
        server.read_exact(&mut data)?;
        assert_eq!(&data, b"hello");
        server.set_read_timeout(Some(Duration::from_millis(20)))?;
        assert_eq!(
            server.read(&mut data).err().map(|e| e.kind()),
            Some(io::ErrorKind::TimedOut)
        );
        server.write_all(b"world")?;
        client.set_read_timeout(Some(Duration::from_secs(1)))?;
        client.read_exact(&mut data)?;
        assert_eq!(&data, b"world");
        let stop = server.try_clone()?;
        server.set_read_timeout(Some(Duration::from_secs(3)))?;
        let reader = std::thread::spawn(move || server.read(&mut data));
        stop.shutdown(Shutdown::Both)?;
        assert_eq!(
            reader
                .join()
                .map_err(|_| io::Error::other("reader failed"))??,
            0
        );
    }
    let start = Instant::now();
    super::super::run_proxy(io::empty(), io::sink(), &path)?;
    assert!(start.elapsed() < Duration::from_secs(3));
    drop(listener);
    let _fresh = Listener::bind(&path)?;
    assert_eq!(
        connect_expected(&path, wrong).err().map(|e| e.kind()),
        Some(io::ErrorKind::PermissionDenied)
    );
    Ok(())
}
