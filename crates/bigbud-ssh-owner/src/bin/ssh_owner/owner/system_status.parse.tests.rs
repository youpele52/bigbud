use super::*;

const OUTPUT: &str = "###OS###
Linux
###HOST###
vps-1
###ARCH###
x86_64
###KERNEL###
6.1.0
###CPU###
cpu 100 0 100 800 0 0 0 0 0 0
cpu0 50 0 50 400 0 0 0 0 0 0
###MEM###
MemTotal: 4096 kB
MemAvailable: 1024 kB
SwapTotal: 2048 kB
SwapFree: 1536 kB
###UPTIME###
1234.5 3.0
###DF###
Filesystem 1024-blocks Used Available Capacity Mounted on
/dev/vda1 10000 2000 8000 20% /
###NET###
Inter-|   Receive | Transmit
 face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed
 eth0: 1024 1 0 0 0 0 0 0 2048 1 0 0 0 0 0 0
###PROCESS###
1 0 init 1024 2048 S 1200
###TEMP###
/sys/class/thermal/thermal_zone0/temp 42000
###END###
";

fn parse(text: &str) -> SystemStatusSample {
    parse_sample(text).expect("complete sample")
}

fn replace_section(name: &str, body: &str) -> String {
    let marker = format!("###{name}###\n");
    let (before, after) = OUTPUT.split_once(&marker).unwrap();
    let (_, rest) = after.split_once("\n###").unwrap();
    format!("{before}{marker}{body}###{rest}")
}

#[test]
fn reads_identity_counters_memory_disk_network_processes_and_sensors() {
    let sample = parse(OUTPUT);
    assert_eq!(sample.os_name, "Linux");
    assert_eq!(sample.hostname.as_deref(), Some("vps-1"));
    assert_eq!(sample.architecture.as_deref(), Some("x86_64"));
    assert_eq!(sample.kernel.as_deref(), Some("6.1.0"));
    assert_eq!(
        sample.cpu,
        Some(SystemStatusCpu {
            total: 1000,
            idle: 800
        })
    );
    assert_eq!(sample.cores.len(), 1);
    assert_eq!(sample.cores[0].name, "cpu0");
    assert_eq!(
        sample.cores[0].counters,
        Some(SystemStatusCpu {
            total: 500,
            idle: 400
        })
    );
    assert_eq!(sample.memory_total_bytes, Some(4096 * 1024));
    assert_eq!(sample.memory_available_bytes, Some(1024 * 1024));
    assert_eq!(sample.swap_total_bytes, Some(2048 * 1024));
    assert_eq!(sample.swap_free_bytes, Some(1536 * 1024));
    assert_eq!(sample.uptime_centiseconds, Some(123_450));
    assert_eq!(sample.filesystems.len(), 1);
    let root = &sample.filesystems[0];
    assert_eq!(
        (root.filesystem.as_str(), root.mount.as_str()),
        ("/dev/vda1", "/")
    );
    assert_eq!(
        (root.total_bytes, root.used_bytes, root.free_bytes),
        (10_000 * 1024, 2000 * 1024, 8000 * 1024)
    );
    assert!(!sample.filesystems_truncated);
    assert_eq!(
        sample.interfaces,
        vec![SystemStatusInterface {
            name: "eth0".into(),
            received_bytes: 1024,
            transmitted_bytes: 2048,
        }]
    );
    let init = &sample.processes[0];
    assert_eq!(
        (init.pid, init.parent_pid, init.name.as_str()),
        (1, 0, "init")
    );
    assert_eq!(
        (init.resident_bytes, init.virtual_bytes),
        (1024 * 1024, 2048 * 1024)
    );
    assert_eq!((init.status.as_str(), init.elapsed_seconds), ("S", 1200));
    assert_eq!(init.cpu_percent_hundredths, None);
    assert!(!sample.processes_truncated);
    assert_eq!(sample.temperatures[0].millidegrees_celsius, 42_000);
    assert_eq!(
        sample.temperatures[0].name,
        "/sys/class/thermal/thermal_zone0/temp"
    );
}

#[test]
fn refuses_incomplete_runs_and_names_an_unsupported_os() {
    assert!(parse_sample(&OUTPUT.replace("###END###", "")).is_none());
    assert!(parse_sample(&OUTPUT.replace("###MEM###", "")).is_none());
    assert!(parse_sample(&OUTPUT.replace("###CPU###", "")).is_none());
    let other = parse(&OUTPUT.replace("Linux", "FreeBSD"));
    assert_eq!(
        other,
        SystemStatusSample {
            os_name: "FreeBSD".into(),
            ..SystemStatusSample::default()
        }
    );
    assert_eq!(parse(&OUTPUT.replace("###OS###\nLinux\n", "")).os_name, "");
}

#[test]
fn leaves_failed_optional_commands_empty() {
    let (before, _) = OUTPUT.split_once("###DF###").unwrap();
    let (_, after) = OUTPUT.split_once("###TEMP###").unwrap();
    let failed = format!("{before}###DF###\n###NET###\n###PROCESS###\n###TEMP###{after}");
    let sample = parse(&failed);
    assert!(sample.cpu.is_some());
    assert!(sample.filesystems.is_empty() && sample.interfaces.is_empty());
    assert!(sample.processes.is_empty() && !sample.processes_truncated);
    let bare = parse("###OS###\nLinux\n###CPU###\n###MEM###\n###END###\n");
    assert_eq!(
        (bare.hostname, bare.architecture, bare.kernel),
        (None, None, None)
    );
    assert_eq!(
        (bare.cpu, bare.memory_total_bytes, bare.uptime_centiseconds),
        (None, None, None)
    );
    let empty = parse(&replace_section("KERNEL", "\n"));
    assert_eq!(empty.kernel, None);
}

#[test]
fn preserves_the_root_disk_beyond_the_cap() {
    let mut rows: String = (0..68)
        .map(|index| format!("/dev/volume{index} 100 30 70 30% /mnt/{index}\n"))
        .collect();
    rows.push_str("/dev/root 1000 200 800 20% /\n");
    let sample = parse(&replace_section(
        "DF",
        &format!("Filesystem 1024-blocks Used Available Capacity Mounted on\n{rows}"),
    ));
    assert_eq!(sample.filesystems.len(), 64);
    assert!(sample.filesystems_truncated);
    let root = &sample.filesystems[63];
    assert_eq!(
        (root.filesystem.as_str(), root.mount.as_str()),
        ("/dev/root", "/")
    );
    assert_eq!(root.total_bytes, 1000 * 1024);
    assert_eq!(sample.filesystems[62].mount, "/mnt/62");
}

#[test]
fn keeps_an_unrelated_mount_without_inventing_a_root() {
    let sample = parse(&OUTPUT.replace(
        "/dev/vda1 10000 2000 8000 20% /",
        "/dev/data 10000 2000 8000 20% /data",
    ));
    assert_eq!(sample.filesystems[0].mount, "/data");
    assert!(sample.filesystems.iter().all(|disk| disk.mount != "/"));
}

#[test]
fn bounds_the_process_inventory_and_reads_its_cpu() {
    let rows: String = (1..=1001)
        .map(|pid| {
            format!(
                "{pid} 0 worker 1024 2048 S 1200 {}\n",
                if pid == 1000 { "95.5" } else { "0.0" }
            )
        })
        .collect();
    let sample = parse(&replace_section("PROCESS", &rows));
    assert_eq!(sample.processes.len(), 1000);
    assert_eq!(sample.processes[999].cpu_percent_hundredths, Some(9550));
    assert_eq!(sample.processes[0].cpu_percent_hundredths, Some(0));
    assert!(sample.processes_truncated);
    let exact: String = (1..=1000)
        .map(|pid| format!("{pid} 0 w 1 1 S 1\n"))
        .collect();
    assert!(!parse(&replace_section("PROCESS", &exact)).processes_truncated);
}

#[test]
fn skips_malformed_rows_without_shifting_core_positions() {
    let sample = parse(&replace_section(
        "CPU",
        "cpu 1 2 3\ncpu0 1 1 1 1 1\ncpu1 1 x 1 1 1\ncpu2 2 2 2 2 2\nintr 1 2 3 4 5 6\n",
    ));
    assert_eq!(sample.cpu, None);
    let names: Vec<_> = sample.cores.iter().map(|core| core.name.as_str()).collect();
    assert_eq!(names, ["cpu0", "cpu1", "cpu2"]);
    assert_eq!(sample.cores[1].counters, None);
    assert_eq!(
        sample.cores[2].counters,
        Some(SystemStatusCpu { total: 10, idle: 4 })
    );

    let mem = parse(&replace_section(
        "MEM",
        "MemTotal: 10 kB\nMemTotal: 20 kB\nMemAvailable: 5 MB\nSwap Total: 1 kB\nSwapFree:3 kB\n",
    ));
    assert_eq!(mem.memory_total_bytes, Some(20 * 1024));
    assert_eq!(
        (
            mem.memory_available_bytes,
            mem.swap_total_bytes,
            mem.swap_free_bytes
        ),
        (None, None, None)
    );

    let disks = parse(&replace_section(
        "DF",
        "header\n/dev/a 1 1 1 1% /a\n/dev/b x 1 1 1% /b\n/dev/c 1 1 1 1 /c\n/dev/d 4 2 2 50% /my mount\n",
    ));
    let mounts: Vec<_> = disks
        .filesystems
        .iter()
        .map(|disk| disk.mount.as_str())
        .collect();
    assert_eq!(mounts, ["/a", "/my mount"]);

    let net = parse(&replace_section(
        "NET",
        "h1\nh2\n lo: 5 0 0 0 0 0 0 0 6 0\n bad 1 2\n short: 1 2 3\n neg: -1 0 0 0 0 0 0 0 1 0\n",
    ));
    assert_eq!(net.interfaces.len(), 1);
    assert_eq!(net.interfaces[0].name, "lo");

    let ps = parse(&replace_section(
        "PROCESS",
        "2 1 Web Content 10 20 S 5 1.0\n3 1 sh 10 20 S\n4 1 sh x 20 S 5\n5 1 sh 10 20 R 5 bad\n",
    ));
    assert_eq!(ps.processes.len(), 1);
    assert_eq!(
        (ps.processes[0].pid, ps.processes[0].cpu_percent_hundredths),
        (5, None)
    );

    let temps = parse(&replace_section(
        "TEMP",
        "a -5000\nb 200000\nc -100000\nd 199999\n e 1000\nf 1000 \ng x\nh 99999999999\n",
    ));
    let readings: Vec<_> = temps
        .temperatures
        .iter()
        .map(|item| (item.name.as_str(), item.millidegrees_celsius))
        .collect();
    assert_eq!(readings, [("a", -5000), ("d", 199_999)]);
}

#[test]
fn splits_sections_like_the_recipe_prints_them() {
    let crlf = parse(
        &OUTPUT
            .replace("###HOST###\n", "###HOST###\r\n")
            .replace("vps-1\n", "  vps-1 \r\n"),
    );
    assert_eq!(crlf.hostname.as_deref(), Some("vps-1"));
    let repeated = parse(&format!(
        "{}###HOST###\nlater\n###END###\n",
        OUTPUT.replace("###END###\n", "")
    ));
    assert_eq!(repeated.hostname.as_deref(), Some("later"));
    let not_marker = parse(&OUTPUT.replace("vps-1", "###host###"));
    assert_eq!(not_marker.hostname.as_deref(), Some("###host###"));
}

#[test]
fn bounds_counts_strings_and_numbers() {
    let long = format!("{}é", "h".repeat(255));
    let sample = parse(&replace_section("HOST", &format!("{long}\n")));
    assert_eq!(sample.hostname.as_deref().map(str::len), Some(255));

    let interfaces: String = (0..70)
        .map(|index| format!(" e{index}: 1 0 0 0 0 0 0 0 2 0\n"))
        .collect();
    let net = parse(&replace_section("NET", &format!("h1\nh2\n{interfaces}")));
    assert_eq!((net.interfaces.len(), net.interfaces_truncated), (64, true));
    let exact: String = (0..64)
        .map(|index| format!(" e{index}: 1 0 0 0 0 0 0 0 2 0\n"))
        .collect();
    assert!(!parse(&replace_section("NET", &format!("h1\nh2\n{exact}"))).interfaces_truncated);

    let cores: String = (0..70)
        .map(|index| format!("cpu{index} 1 1 1 1 1\n"))
        .collect();
    assert_eq!(
        parse(&replace_section("CPU", &format!("cpu 1 1 1 1 1\n{cores}")))
            .cores
            .len(),
        64
    );

    let temps: String = (0..70).map(|index| format!("t{index} 1000\n")).collect();
    assert_eq!(
        parse(&replace_section("TEMP", &temps)).temperatures.len(),
        64
    );

    let huge = parse(&replace_section(
        "MEM",
        "MemTotal: 9007199254740992 kB\nMemAvailable: 8796093022207 kB\n",
    ));
    assert_eq!(huge.memory_total_bytes, None);
    assert_eq!(huge.memory_available_bytes, Some(8_796_093_022_207 * 1024));
    let overflow = parse(&replace_section("CPU", "cpu 9007199254740991 1 1 1 1\n"));
    assert_eq!(overflow.cpu, None);
    let long_mount = format!("header\n/dev/x 1 1 1 1% /{}\n", "m".repeat(1024));
    assert!(
        parse(&replace_section("DF", &long_mount))
            .filesystems
            .is_empty()
    );
}

#[test]
fn scales_fractional_values_exactly_to_hundredths() {
    assert_eq!(hundredths("1234.56"), Some(123_456));
    assert_eq!(hundredths("0.29"), Some(29));
    assert_eq!(hundredths("7"), Some(700));
    assert_eq!(hundredths("-1"), None);
    assert_eq!(hundredths("NaN"), None);
    assert_eq!(hundredths("inf"), None);
    assert_eq!(hundredths(""), None);
}
