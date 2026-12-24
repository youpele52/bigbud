//! Export and adopt within one process: the exporting handle stays unread, as after `exec`.

use super::super::freeze::Pause;
use super::super::*;
use std::time::{Duration, Instant};

/// One pause exists per process, so these tests take turns.
static PAUSE: Mutex<()> = Mutex::new(());

fn spawn(id: &str, script: &str) -> PtyJob {
    PtyHandle::spawn(
        id.to_owned(),
        &std::env::temp_dir(),
        "sh",
        &["-c".to_owned(), script.to_owned()],
        90,
        31,
        &[],
    )
    .unwrap()
}

fn frozen<T>(run: impl FnOnce(&freeze::Frozen<'_>) -> T) -> T {
    let _one = PAUSE.lock().unwrap_or_else(|error| error.into_inner());
    let pause = Pause::begin().unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(frozen) = pause.try_freeze() {
            return run(&frozen);
        }
        assert!(Instant::now() < deadline, "terminals never settled");
        std::thread::sleep(Duration::from_millis(1));
    }
}

/// Exports `handle` and adopts it with its own descriptor, as the next program would.
fn move_over(handle: &PtyHandle) -> AdoptedPty {
    let (transfer, master) = frozen(|frozen| {
        let (transfer, master) = handle.export(frozen).unwrap();
        // SAFETY: test-only duplicate of a descriptor the exporting handle keeps open.
        let copy = unsafe { libc::dup(master.unwrap()) };
        (transfer, copy)
    });
    PtyHandle::adopt(transfer, Some(claim_inherited(master).unwrap())).unwrap()
}

fn output(events: &[PtyEvent]) -> Vec<u8> {
    events
        .iter()
        .filter_map(|event| match event {
            PtyEvent::Output(bytes) => Some(bytes.to_vec()),
            PtyEvent::Exited { .. } => None,
        })
        .flatten()
        .collect()
}

#[test]
fn an_adopted_shell_keeps_its_input_output_size_and_exit_code() {
    let job = spawn(
        "move-shell",
        "stty -echo; read a; read b; echo \"$a-$b\"; exit 7",
    );
    assert!(job.handle.write_input(1, b"one\n").unwrap());
    job.handle.append_output(b"before".to_vec()).unwrap();
    let moved = move_over(&job.handle);
    assert_eq!(moved.handle.pid, job.handle.pid);
    assert_eq!(moved.handle.window_size(), Some((90, 31)));
    let replay = moved.handle.replay(0).unwrap();
    assert_eq!(replay.len(), 1);
    assert_eq!(
        moved
            .handle
            .append_output(b"after".to_vec())
            .unwrap()
            .sequence,
        2
    );
    // The same input sequence is a repeat, not a second write; a different payload conflicts.
    assert!(!moved.handle.write_input(1, b"one\n").unwrap());
    assert!(matches!(
        moved.handle.write_input(1, b"other"),
        Err(PtyError::InputConflict)
    ));
    assert!(moved.handle.write_input(2, b"two\n").unwrap());
    let events = read_events(moved.reader.unwrap(), &moved.handle);
    assert!(
        String::from_utf8_lossy(&output(&events)).contains("one-two"),
        "{events:?}"
    );
    assert!(matches!(
        events.last(),
        Some(PtyEvent::Exited {
            exit_code: Some(7),
            signal: None
        })
    ));
}

#[test]
fn a_child_that_exited_during_the_switch_still_reports_its_output_and_code() {
    // macOS keeps an exiting shell alive until its output is read, so only a silent one can be
    // reaped before the switch.
    for (reaped_before, words) in [(false, "last-words"), (true, "")] {
        let job = spawn("move-exit", &format!("printf '{words}'; exit 5"));
        // The shell is gone or going before the switch, and sometimes already reaped.
        let deadline = Instant::now() + Duration::from_secs(10);
        if reaped_before {
            while job.handle.inner.child.poll().unwrap().is_none() {
                assert!(Instant::now() < deadline);
                std::thread::sleep(Duration::from_millis(2));
            }
        } else {
            std::thread::sleep(Duration::from_millis(200));
        }
        let moved = move_over(&job.handle);
        let events = read_events(moved.reader.unwrap(), &moved.handle);
        assert_eq!(output(&events), words.as_bytes(), "reaped={reaped_before}");
        assert!(matches!(
            events.last(),
            Some(PtyEvent::Exited {
                exit_code: Some(5),
                ..
            })
        ));
    }
}

#[test]
fn a_delivered_exit_moves_without_a_descriptor() {
    let job = spawn("move-done", "exit 3");
    let events = read_events(job.reader, &job.handle);
    assert!(matches!(events.last(), Some(PtyEvent::Exited { .. })));
    job.handle.mark_exited(Some(3), None).unwrap();
    let (transfer, master) = frozen(|frozen| job.handle.export(frozen).unwrap());
    assert!(master.is_none());
    let moved = PtyHandle::adopt(transfer, None).unwrap();
    assert!(moved.reader.is_none());
    assert_eq!(
        moved.handle.snapshot().unwrap(),
        job.handle.snapshot().unwrap()
    );
    assert!(moved.handle.child_reaped());
    let deadline = Instant::now() + Duration::from_secs(5);
    while !moved.handle.native_settled() {
        assert!(Instant::now() < deadline, "adopted exit never settled");
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn a_closing_terminal_and_a_foreign_process_are_refused() {
    let job = spawn("move-closing", "sleep 30");
    let (mut transfer, _) = frozen(|frozen| job.handle.export(frozen).unwrap());
    // PID 1 is never our child: adopting it must fail before any signal can be sent to it.
    transfer.pid = 1;
    // SAFETY: test-only duplicate of a descriptor the exporting handle keeps open.
    let copy = unsafe {
        let master = job.handle.inner.master.lock().unwrap();
        libc::dup(master.as_ref().unwrap().as_raw_fd())
    };
    let master = claim_inherited(copy).unwrap();
    assert!(PtyHandle::adopt(transfer, Some(master)).is_err());

    job.handle.close(true).unwrap();
    let refused = frozen(|frozen| job.handle.export(frozen).map(|_| ()));
    assert_eq!(refused, Err(TransferError::Closing));
    let events = read_events(job.reader, &job.handle);
    assert!(matches!(events.last(), Some(PtyEvent::Exited { .. })));
}

#[test]
fn a_pause_stops_reads_and_releases_them_again() {
    let job = spawn("move-pause", "while :; do echo tick; sleep 0.01; done");
    let handle = Arc::clone(&job.handle);
    let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let seen = Arc::clone(&count);
    let reader = std::thread::spawn(move || {
        run_events(job.reader, &job.handle, |event| {
            if matches!(event, PtyEvent::Output(_)) {
                seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
        });
    });
    let read = || count.load(std::sync::atomic::Ordering::SeqCst);
    let deadline = Instant::now() + Duration::from_secs(10);
    while read() < 3 {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(5));
    }
    let stopped = frozen(|_| {
        let before = read();
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(read(), before, "output was read while frozen");
        before
    });
    while read() <= stopped {
        assert!(Instant::now() < deadline, "reads never continued");
        std::thread::sleep(Duration::from_millis(5));
    }
    handle.close(true).unwrap();
    reader.join().unwrap();
}

#[test]
fn descriptors_are_inheritable_only_while_allowed() {
    let file = std::fs::File::open("/dev/null").unwrap();
    let fd = file.as_raw_fd();
    // SAFETY: reads the flags of a descriptor this test owns.
    let flags = || unsafe { libc::fcntl(fd, libc::F_GETFD) };
    assert_eq!(flags(), libc::FD_CLOEXEC);
    let allowed = InheritedDescriptors::allow(vec![fd]).unwrap();
    assert_eq!(flags(), 0);
    drop(allowed);
    assert_eq!(flags(), libc::FD_CLOEXEC);
    assert!(claim_inherited(1).is_err());
    assert!(claim_inherited(9_999).is_err());
}
