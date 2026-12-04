use std::io::{self, BufReader, BufWriter, Write};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::thread;
use std::time::{Duration, Instant};

use bigbud_desktop_supervisor::{
    DEFAULT_MAX_FRAME_BYTES, Limits, LinkTiming, OwnerSession, Supervisor, error_frame, read_frame,
    recovery_frame, v1, write_frame,
};

const ACK_TIMEOUT_ENV: &str = "BIGBUD_SUPERVISOR_ACK_TIMEOUT_MS";
const LINK_HEARTBEAT_ENV: &str = "BIGBUD_SUPERVISOR_LINK_HEARTBEAT_MS";
const LINK_SUSPECT_ENV: &str = "BIGBUD_SUPERVISOR_LINK_SUSPECT_MS";
const LINK_RECONNECT_ENV: &str = "BIGBUD_SUPERVISOR_LINK_RECONNECT_MS";
const MAX_WATCHDOG_INTERVAL_MS: u64 = 100;

/// Delivery state and the owner session share one lock so the watchdog can
/// advance link health and report it with consistent consumer metrics.
struct Runtime {
    supervisor: Supervisor,
    session: OwnerSession,
}

type SharedRuntime = Arc<Mutex<Runtime>>;
type SharedWriter = Arc<Mutex<BufWriter<io::Stdout>>>;

fn invalid_input(message: String) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

fn positive_env_millis(name: &str) -> Result<Option<u64>, io::Error> {
    let Some(raw) = std::env::var_os(name) else {
        return Ok(None);
    };
    let value = raw
        .into_string()
        .map_err(|_| invalid_input(format!("{name} must be valid UTF-8")))?;
    let millis = value
        .parse::<u64>()
        .map_err(|error| invalid_input(format!("{name} must be an unsigned integer: {error}")))?;
    if millis == 0 {
        return Err(invalid_input(format!("{name} must be greater than zero")));
    }
    Ok(Some(millis))
}

fn configured_limits() -> Result<Limits, io::Error> {
    let mut limits = Limits::default();
    if let Some(timeout) = positive_env_millis(ACK_TIMEOUT_ENV)? {
        limits.acknowledgement_timeout_ms = timeout;
    }
    Ok(limits)
}

fn configured_link_timing() -> Result<LinkTiming, io::Error> {
    let defaults = LinkTiming::default();
    let timing = LinkTiming {
        heartbeat_interval_ms: positive_env_millis(LINK_HEARTBEAT_ENV)?
            .unwrap_or(defaults.heartbeat_interval_ms),
        suspect_after_ms: positive_env_millis(LINK_SUSPECT_ENV)?
            .unwrap_or(defaults.suspect_after_ms),
        reconnect_after_ms: positive_env_millis(LINK_RECONNECT_ENV)?
            .unwrap_or(defaults.reconnect_after_ms),
    };
    if timing.suspect_after_ms >= timing.reconnect_after_ms {
        return Err(invalid_input(format!(
            "{LINK_SUSPECT_ENV} must be less than {LINK_RECONNECT_ENV}"
        )));
    }
    Ok(timing)
}

fn lock_runtime(runtime: &SharedRuntime) -> io::Result<std::sync::MutexGuard<'_, Runtime>> {
    runtime
        .lock()
        .map_err(|_| io::Error::other("desktop supervisor state lock is poisoned"))
}

fn write_frames(writer: &SharedWriter, frames: Vec<v1::Frame>) -> io::Result<()> {
    if frames.is_empty() {
        return Ok(());
    }
    let mut writer = writer
        .lock()
        .map_err(|_| io::Error::other("desktop supervisor stdout lock is poisoned"))?;
    for frame in frames {
        write_frame(&mut *writer, &frame, DEFAULT_MAX_FRAME_BYTES).map_err(io::Error::other)?;
    }
    writer.flush()
}

fn run_watchdog(
    runtime: SharedRuntime,
    writer: SharedWriter,
    stop: Arc<AtomicBool>,
    started: Instant,
    interval: Duration,
) -> io::Result<()> {
    while !stop.load(Ordering::Acquire) {
        thread::sleep(interval);
        if stop.load(Ordering::Acquire) {
            break;
        }
        let now_ms = started.elapsed().as_millis() as u64;
        let frames = {
            let mut runtime = lock_runtime(&runtime)?;
            let Runtime {
                supervisor,
                session,
            } = &mut *runtime;
            let mut frames: Vec<_> = supervisor
                .check_timeouts(now_ms)
                .into_iter()
                .map(recovery_frame)
                .collect();
            let _action = session.tick_link(now_ms);
            frames.extend(session.link_report(supervisor, now_ms));
            frames
        };
        write_frames(&writer, frames)?;
    }
    Ok(())
}

fn run_input_loop(
    runtime: &SharedRuntime,
    writer: &SharedWriter,
    started: Instant,
) -> Result<(), Box<dyn std::error::Error>> {
    let stdin = io::stdin();
    let mut reader = BufReader::new(stdin.lock());
    loop {
        let Some(frame) = read_frame(&mut reader, DEFAULT_MAX_FRAME_BYTES)? else {
            return Ok(());
        };
        let now_ms = started.elapsed().as_millis() as u64;
        let (responses, close) = {
            let mut runtime = lock_runtime(runtime)?;
            let Runtime {
                supervisor,
                session,
            } = &mut *runtime;
            let (mut responses, close) = match session.handle_frame(supervisor, frame, now_ms) {
                Ok(result) => (result.responses, result.close),
                Err(error) => (vec![error_frame(&error)], false),
            };
            responses.extend(session.link_report(supervisor, now_ms));
            (responses, close)
        };
        write_frames(writer, responses)?;
        if close {
            return Ok(());
        }
    }
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let limits = configured_limits()?;
    let link_timing = configured_link_timing()?;
    let started = Instant::now();
    let runtime = Arc::new(Mutex::new(Runtime {
        supervisor: Supervisor::new(limits),
        session: OwnerSession::new(limits, format!("supervisor-{}", std::process::id()))
            .with_link_timing(link_timing),
    }));
    let writer = Arc::new(Mutex::new(BufWriter::new(io::stdout())));
    let stop = Arc::new(AtomicBool::new(false));
    let interval = Duration::from_millis(
        limits
            .acknowledgement_timeout_ms
            .min(MAX_WATCHDOG_INTERVAL_MS),
    );
    let watchdog = {
        let runtime = Arc::clone(&runtime);
        let writer = Arc::clone(&writer);
        let stop = Arc::clone(&stop);
        thread::spawn(move || run_watchdog(runtime, writer, stop, started, interval))
    };

    let input_result = run_input_loop(&runtime, &writer, started);
    stop.store(true, Ordering::Release);
    let watchdog_result = watchdog
        .join()
        .map_err(|_| io::Error::other("desktop supervisor watchdog panicked"))?;
    input_result?;
    watchdog_result?;
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args
        .first()
        .is_some_and(|arg| arg == "--thread-organization")
    {
        let [_, nonce, generation] = args.as_slice() else {
            return Err(
                io::Error::other("expected organisation owner nonce and generation").into(),
            );
        };
        let generation = generation.parse::<u64>()?;
        return bigbud_desktop_supervisor::organization::runtime::run(nonce.clone(), generation)
            .map_err(Into::into);
    }
    if args.first().is_some_and(|arg| arg == "--inspect-process") {
        let [_, pid] = args.as_slice() else {
            return Err(io::Error::other("expected one process id").into());
        };
        return bigbud_desktop_supervisor::process_identity::run(pid);
    }
    if std::env::args()
        .skip(1)
        .any(|arg| arg == "--system-monitor")
    {
        return bigbud_desktop_supervisor::system_monitor::run().map_err(Into::into);
    }
    run()
}
