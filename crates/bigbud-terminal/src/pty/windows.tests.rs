use super::*;
use crate::terminal_policy::probe::ProcessProbe;
use std::time::{Duration, Instant};

#[test]
fn nonlocal_launch_is_refused_before_native_setup() {
    assert!(matches!(
        PtyHandle::spawn(
            "remote".into(),
            &std::env::temp_dir(),
            "cmd.exe",
            &[],
            80,
            24,
            &[]
        ),
        Err(PtyError::Unsupported)
    ));
}

#[test]
fn unicode_environment_is_case_insensitive_and_host_identity_is_protected() {
    let block = environment::environment(&[
        ("Path".into(), "discard".into()),
        ("PATH".into(), "C:\\例".into()),
        ("SystemRoot".into(), "discard".into()),
    ])
    .unwrap();
    let text = String::from_utf16(&block).unwrap();
    assert!(text.ends_with("\0\0"));
    assert!(text.contains("PATH=C:\\例\0"));
    assert!(!text.contains("=discard\0"));
    assert!(environment::environment(&[("X".into(), "bad\0value".into())]).is_err());
    assert!(environment::executable(".\\cmd.exe").is_err());
    assert!(environment::command("cmd", &["x\0y".into()]).is_err());
    let line =
        environment::command("pwsh", &["".into(), "two words\\".into(), "a\"b".into()]).unwrap();
    assert_eq!(
        String::from_utf16(&line).unwrap(),
        "\"pwsh\" \"\" \"two words\\\\\" \"a\\\"b\"\0"
    );
}

fn shell(id: &str) -> (Arc<PtyHandle>, std::thread::JoinHandle<()>) {
    let cmd = Path::new(&std::env::var_os("SystemRoot").unwrap()).join(r"System32\cmd.exe");
    let job = PtyHandle::spawn_with_launch(
        id.into(),
        &std::env::temp_dir(),
        cmd.to_str().unwrap(),
        &["/d".into(), "/q".into()],
        (80, 24),
        &[("BIGBUD_TEST".into(), "conpty-marker".into())],
        true,
    )
    .unwrap();
    let handle = job.handle.clone();
    // No subscriber: output must still enter the replay ring.
    let worker = std::thread::spawn(move || {
        run_events(job.reader, &job.handle, |event| match event {
            PtyEvent::Output(bytes) => {
                if job.handle.is_running() {
                    let _closed_during_append = job.handle.append_output(bytes);
                }
            }
            PtyEvent::Exited { exit_code, signal } => {
                job.handle.mark_exited(exit_code, signal).unwrap()
            }
        })
    });
    (handle, worker)
}

fn until(handle: &PtyHandle, ready: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !ready() {
        if Instant::now() >= deadline {
            handle.force_kill().unwrap();
            panic!("ConPTY did not settle by deadline");
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn interactive_resize_input_exit_and_detached_replay() {
    let (handle, worker) = shell("conpty-replay");
    handle.resize(110, 36).unwrap();
    let input = b"echo %BIGBUD_TEST%\r";
    assert!(handle.write_input(1, input).unwrap());
    assert!(!handle.write_input(1, input).unwrap());
    assert!(handle.write_input(2, b"exit 37\r").unwrap());
    until(&handle, || worker.is_finished() && handle.native_settled());
    worker.join().unwrap();
    let snapshot = handle.snapshot().unwrap();
    assert_eq!(snapshot.state, PtyState::Exited);
    assert_eq!(snapshot.exit_code, Some(37));
    assert_eq!(snapshot.signal, None);
    let output = handle
        .replay(0)
        .unwrap()
        .into_iter()
        .flat_map(|chunk| chunk.bytes.to_vec())
        .collect::<Vec<_>>();
    assert!(String::from_utf8_lossy(&output).contains("conpty-marker"));
    handle.acknowledge(snapshot.next_sequence - 1).unwrap();
    assert!(matches!(handle.replay(0), Err(PtyError::ReplayGap { .. })));
}

#[test]
fn foreground_child_is_contained_until_job_termination() {
    let (handle, worker) = shell("conpty-tree");
    let probe = ProcessProbe::new();
    until(&handle, || handle.foreground_program(&probe) == Some(false));
    handle
        .write_input(1, b"%SystemRoot%\\System32\\more.com\r")
        .unwrap();
    until(&handle, || {
        handle.foreground_program(&probe) == Some(true)
            && process::active(&handle.inner.child.job).unwrap() > 1
    });
    handle.terminate().unwrap();
    until(&handle, || worker.is_finished() && handle.native_settled());
    worker.join().unwrap();
    assert_eq!(process::active(&handle.inner.child.job).unwrap(), 0);
    assert_eq!(handle.snapshot().unwrap().state, PtyState::Closed);
}
