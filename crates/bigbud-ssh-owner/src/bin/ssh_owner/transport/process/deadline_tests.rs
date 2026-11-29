use super::*;

#[test]
fn run_until_deadline_stops_the_command_and_keeps_what_it_printed() {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", "printf partial; exec /bin/sleep 8"]);
    let start = Instant::now();
    let (output, stopped) = run_until_deadline(command, start + Duration::from_millis(300), 64)
        .map_err(|_| "deadline run failed")
        .expect("a stopped command still returns its output");
    assert!(start.elapsed() < Duration::from_secs(2));
    assert!(stopped && output.truncated);
    assert!(!output.status.success());
    assert_eq!(output.stdout, b"partial");
}

#[test]
fn run_until_deadline_reports_a_finished_command_like_run() {
    let mut command = Command::new("/usr/bin/printf");
    command.arg("done");
    let (output, stopped) =
        run_until_deadline(command, Instant::now() + Duration::from_secs(2), 64)
            .map_err(|_| "printf failed")
            .expect("fixture print succeeds");
    assert!(output.status.success());
    assert!(!stopped && !output.truncated);
    assert_eq!(output.stdout, b"done");
}
