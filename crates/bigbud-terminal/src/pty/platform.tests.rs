use super::*;
use crate::pty::{PtyHandle, read_events};
use std::cell::RefCell;
use std::io::Read;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

type Hook = Box<dyn FnOnce(i32) -> io::Result<()>>;
thread_local! { static BEFORE: RefCell<Option<Hook>> = RefCell::new(None); }
pub(super) fn before_setup(fd: i32) -> io::Result<()> {
    BEFORE.with(|hook| match hook.borrow_mut().take() {
        Some(hook) => hook(fd),
        None => Ok(()),
    })
}

fn wait_for_helper(child: &mut Child, timeout: Duration) -> io::Result<ExitStatus> {
    let deadline = Instant::now() + timeout;
    let failure = loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(5)),
            Ok(None) => {
                break io::Error::new(io::ErrorKind::TimedOut, "descriptor helper timed out");
            }
            Err(error) => break error,
        }
    };
    // The helper may have exited between try_wait and kill. Reap in either case.
    let _kill = child.kill();
    child.wait()?;
    Err(failure)
}

#[test]
fn timed_out_descriptor_helper_is_reaped() {
    let mut child = crate::spawn_gate::spawn(Command::new("sleep").arg("30")).unwrap();
    let error = wait_for_helper(&mut child, Duration::ZERO).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::TimedOut);
    assert!(child.try_wait().unwrap().is_some());
}

#[test]
fn concurrent_production_command_spawn_cannot_inherit_a_pty_master_during_cloexec_setup() {
    let (prepared, job_ready) = mpsc::channel();
    let (created, master) = mpsc::channel();
    let (resume, resumed) = mpsc::channel();
    let pty_worker = std::thread::spawn(move || {
        BEFORE.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |fd| {
                let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
                // SAFETY: master is live and exclusively owned; stat is writable.
                assert_eq!(unsafe { libc::fstat(fd, stat.as_mut_ptr()) }, 0);
                // SAFETY: successful fstat initialized the complete native stat.
                let stat = unsafe { stat.assume_init() };
                created.send((fd, stat.st_dev, stat.st_ino)).unwrap();
                resumed.recv_timeout(Duration::from_secs(3)).unwrap();
                Ok(())
            }))
        });
        let job = PtyHandle::spawn(
            "inheritance".into(),
            &std::env::current_dir().unwrap(),
            "sh",
            &["-c".into(), "printf done".into()],
            80,
            24,
            &[],
        )
        .unwrap();
        prepared.send(job).unwrap();
    });
    let (fd, device, inode) = master.recv_timeout(Duration::from_secs(3)).unwrap();
    let (started, ready) = mpsc::channel();
    let (finished, done) = mpsc::channel();
    let process_worker = std::thread::spawn(move || {
        crate::spawn_gate::observe_contention(started);
        let module = module_path!()
            .strip_prefix(concat!(env!("CARGO_CRATE_NAME"), "::"))
            .unwrap();
        let mut child = crate::spawn_gate::spawn(
            Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    &format!("{module}::inherited_descriptor_helper"),
                    "--nocapture",
                ])
                .env("BIGBUD_TEST_MASTER_STAT", format!("{fd}/{device}/{inode}"))
                .stdout(Stdio::piped()),
        )
        .unwrap();
        let result = wait_for_helper(&mut child, Duration::from_secs(3));
        // The helper has exited and spawns no descendants. Limit captured harness output.
        let mut output = String::new();
        child
            .stdout
            .take()
            .unwrap()
            .take(4096)
            .read_to_string(&mut output)
            .unwrap();
        assert!(
            output.contains(&format!("inspected-master:{fd}/{device}/{inode}")),
            "descriptor helper did not confirm inspection: {output}"
        );
        finished.send(result).unwrap();
    });
    ready.recv_timeout(Duration::from_secs(3)).unwrap();
    let early = done.try_recv();
    resume.send(()).unwrap();
    let job = job_ready.recv_timeout(Duration::from_secs(4)).unwrap();
    pty_worker.join().unwrap();
    assert!(
        matches!(early, Err(mpsc::TryRecvError::Empty)),
        "spawn escaped the shared descriptor gate"
    );
    let status = done.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
    process_worker.join().unwrap();
    assert!(status.success(), "descriptor helper failed: {status}");
    read_events(job.reader, &job.handle);
}

#[test]
fn failed_postfork_setup_transfers_child_to_owned_pending_reap_registry() {
    BEFORE.with(|hook| {
        *hook.borrow_mut() = Some(Box::new(|_| {
            Err(io::Error::other("injected setup failure"))
        }))
    });
    assert!(
        PtyHandle::spawn(
            "setup-failure".into(),
            &std::env::current_dir().unwrap(),
            "sh",
            &["-c".into(), "trap '' TERM HUP; sleep 30".into()],
            80,
            24,
            &[]
        )
        .is_err()
    );
    let pending = super::super::cleanup::retained_children();
    assert!(!pending.is_empty(), "failed child must not be abandoned");
    let _owner = super::super::cleanup::CleanupOwner::start().unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    while pending.iter().any(|child| !child.reaped()) && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(pending.iter().all(|child| child.reaped()));
}

#[test]
fn inherited_descriptor_helper() {
    let Ok(identity) = std::env::var("BIGBUD_TEST_MASTER_STAT") else {
        return;
    };
    let fields = identity.split('/').collect::<Vec<_>>();
    let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
    // SAFETY: fstat only inspects this process's numeric fd; no signal or mutation.
    if unsafe { libc::fstat(fields[0].parse::<i32>().unwrap(), stat.as_mut_ptr()) } == 0 {
        // SAFETY: successful fstat initialized stat, even if fd was reused by stdio.
        let stat = unsafe { stat.assume_init() };
        assert_ne!(
            (stat.st_dev.to_string(), stat.st_ino.to_string()),
            (fields[1].to_owned(), fields[2].to_owned()),
            "inherited unrelated PTY master"
        );
    } else {
        assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::EBADF));
    }
    println!("inspected-master:{identity}");
}
