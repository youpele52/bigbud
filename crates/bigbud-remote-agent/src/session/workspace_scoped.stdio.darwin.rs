//! Darwin reports both named FIFOs and anonymous pipes as S_IFIFO. The kernel
//! descriptor kind distinguishes a pipe from a filesystem vnode.
use std::mem::{size_of, size_of_val};

pub(super) fn private_stream(fd: libc::c_int) -> bool {
    let mut entries = [libc::proc_fdinfo {
        proc_fd: -1,
        proc_fdtype: 0,
    }; 64];
    // SAFETY: this queries only our own process. The initialized fixed array is
    // writable for exactly the requested byte count; truncated replies fail closed.
    let bytes = unsafe {
        libc::proc_pidinfo(
            libc::getpid(),
            libc::PROC_PIDLISTFDS,
            0,
            entries.as_mut_ptr().cast(),
            size_of_val(&entries) as libc::c_int,
        )
    };
    if bytes <= 0
        || bytes as usize >= size_of_val(&entries)
        || !(bytes as usize).is_multiple_of(size_of::<libc::proc_fdinfo>())
    {
        return false;
    }
    match entries
        .iter()
        .take(bytes as usize / size_of::<libc::proc_fdinfo>())
        .find(|entry| entry.proc_fd == fd)
        .map(|entry| entry.proc_fdtype)
    {
        kind if kind == Some(libc::PROX_FDTYPE_PIPE as u32) => true,
        kind if kind == Some(libc::PROX_FDTYPE_SOCKET as u32) => private_socket_pair(fd),
        _ => false,
    }
}

fn private_socket_pair(fd: libc::c_int) -> bool {
    let mut kind: libc::c_int = 0;
    let mut len = size_of_val(&kind) as libc::socklen_t;
    // SAFETY: kind and len describe one writable integer socket option.
    if unsafe {
        libc::getsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_TYPE,
            std::ptr::from_mut(&mut kind).cast(),
            &mut len,
        )
    } != 0
        || kind != libc::SOCK_STREAM
    {
        return false;
    }
    for address in [libc::getsockname, libc::getpeername] {
        let mut name = std::mem::MaybeUninit::<libc::sockaddr_un>::zeroed();
        let mut len = size_of::<libc::sockaddr_un>() as libc::socklen_t;
        // Darwin returns an empty generic sockaddr for each endpoint of socketpair.
        // SAFETY: name is a zeroed sockaddr_un buffer with its actual capacity.
        if unsafe { address(fd, name.as_mut_ptr().cast(), &mut len) } != 0 {
            return false;
        }
        // SAFETY: the initialized prefix came from the kernel; remaining bytes are zero.
        let name = unsafe { name.assume_init() };
        if len as usize != size_of::<libc::sockaddr>()
            || name.sun_len as libc::socklen_t != len
            || name.sun_family as libc::c_int != libc::AF_UNIX
            || name.sun_path.iter().any(|byte| *byte != 0)
        {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{File, create_dir, remove_dir_all};
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::OpenOptionsExt;
    use std::os::unix::net::{UnixDatagram, UnixListener, UnixStream};

    #[test]
    fn accepts_only_private_pipes_and_stream_pairs() {
        let (reader, writer) = std::io::pipe().unwrap();
        assert!(private_stream(reader.as_raw_fd()));
        assert!(private_stream(writer.as_raw_fd()));
        let (a, b) = UnixStream::pair().unwrap();
        assert!(private_stream(a.as_raw_fd()));
        assert!(private_stream(b.as_raw_fd()));
        let (datagram, _other) = UnixDatagram::pair().unwrap();
        assert!(!private_stream(datagram.as_raw_fd()));
        assert!(!private_stream(
            File::open("/dev/null").unwrap().as_raw_fd()
        ));
        assert!(!private_stream(-1));
    }

    #[test]
    fn refuses_named_fifo_and_connected_pathname_socket() {
        let root = std::env::temp_dir().join(format!("bb-fd-{}", std::process::id()));
        create_dir(&root).unwrap();
        let path = root.join("socket");
        let listener = UnixListener::bind(&path).unwrap();
        let client = UnixStream::connect(&path).unwrap();
        let (server, _) = listener.accept().unwrap();
        assert!(!private_stream(client.as_raw_fd()));
        assert!(!private_stream(server.as_raw_fd()));
        let fifo = root.join("fifo");
        let name = std::ffi::CString::new(fifo.as_os_str().as_encoded_bytes()).unwrap();
        // SAFETY: name points to a live NUL-terminated path in the test directory.
        assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
        let reader = File::options()
            .read(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(fifo)
            .unwrap();
        assert!(!private_stream(reader.as_raw_fd()));
        remove_dir_all(root).unwrap();
    }
}
