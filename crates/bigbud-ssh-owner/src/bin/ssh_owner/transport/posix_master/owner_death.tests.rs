use super::arm;
use std::{
    process::Command,
    time::{Duration, Instant},
};

fn exited_within(child: &mut std::process::Child, limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    while Instant::now() < deadline {
        if child.try_wait().expect("try_wait").is_some() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    false
}

#[test]
fn closing_the_owner_end_kills_the_master() {
    let mut master = Command::new("/bin/sleep").arg("30").spawn().expect("spawn");
    let watch = arm(master.id()).expect("arm");
    // Same kernel path as an owner exit or SIGKILL: the only write end closes.
    drop(watch);
    assert!(exited_within(&mut master, Duration::from_secs(5)));
}

#[test]
fn a_disarmed_watch_never_signals_the_master() {
    let mut master = Command::new("/bin/sleep").arg("30").spawn().expect("spawn");
    let watch = arm(master.id()).expect("arm");
    watch.disarm();
    assert!(!exited_within(&mut master, Duration::from_millis(300)));
    master.kill().expect("kill");
    master.wait().expect("wait");
}

const OWNER_ROLE: &str = "BIGBUD_TEST_CONNECTOR_OWNER";

/// Runs only inside the re-executed "owner" process: launches a connector
/// shaped like `attach_connector` (private pipes, no environment), arms the
/// watchdog, reports the helper PID and waits to be SIGKILLed.
#[test]
#[ignore = "helper process for the connector SIGKILL test"]
fn connector_owner_role() {
    if std::env::var_os(OWNER_ROLE).is_none() {
        return;
    }
    let mut connector = Command::new("/bin/sleep")
        .arg("60")
        .env_clear()
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("spawn connector");
    let _watch = arm(connector.id()).expect("arm");
    println!("CONNECTOR={}", connector.id());
    std::thread::sleep(Duration::from_secs(60));
    let _ = connector.kill();
    let _ = connector.wait();
}

#[test]
fn sigkill_of_the_owner_leaves_no_connector() {
    use std::io::{BufRead, BufReader};
    let mut owner = Command::new(std::env::current_exe().expect("exe"))
        .args(["--exact", "--ignored", "--nocapture"])
        .arg("transport::posix_master::owner_death::tests::connector_owner_role")
        .env(OWNER_ROLE, "1")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("spawn owner");
    let mut lines = BufReader::new(owner.stdout.take().expect("stdout")).lines();
    let pid: libc::pid_t = lines
        .find_map(|line| line.ok()?.strip_prefix("CONNECTOR=")?.parse().ok())
        .expect("connector pid");
    // SAFETY: signals only the owner child this test spawned.
    assert_eq!(
        unsafe { libc::kill(owner.id() as libc::pid_t, libc::SIGKILL) },
        0
    );
    owner.wait().expect("reap owner");
    let deadline = Instant::now() + Duration::from_secs(5);
    // The orphaned helper is reparented to init, which reaps it once killed.
    // SAFETY: signal 0 only probes for existence.
    while unsafe { libc::kill(pid, 0) } == 0 {
        assert!(
            Instant::now() < deadline,
            "connector {pid} outlived its owner"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}
