//! W7 remote system stats vectors (Request 180 / Reply 101): the request has
//! no operands and the reply carries the owner's typed parse of its recipe.

use std::collections::BTreeMap;

use super::{assert_frame, reply, request, v1};
use v1::{reply::Outcome, request::Operation};

pub(super) fn verify(values: &mut BTreeMap<&str, Vec<u8>>) {
    let cpu = |total, idle| Some(v1::SystemStatusCpu { total, idle });
    for (name, payload) in [
        (
            "sample_system_status",
            request(Operation::SampleSystemStatus(v1::SampleSystemStatus {})),
        ),
        (
            "system_status_sample",
            reply(Outcome::SystemStatusSample(v1::SystemStatusSample {
                os_name: "Linux".into(),
                hostname: Some("vps-1".into()),
                architecture: Some("x86_64".into()),
                kernel: Some("6.1.0".into()),
                cpu: cpu(1000, 800),
                cores: vec![v1::SystemStatusCore {
                    name: "cpu0".into(),
                    counters: cpu(500, 400),
                }],
                memory_total_bytes: Some(4_194_304),
                memory_available_bytes: Some(1_048_576),
                swap_total_bytes: Some(2_097_152),
                swap_free_bytes: Some(1_572_864),
                uptime_centiseconds: Some(123_450),
                filesystems: vec![v1::SystemStatusFilesystem {
                    filesystem: "/dev/vda1".into(),
                    mount: "/".into(),
                    total_bytes: 10_240_000,
                    used_bytes: 2_048_000,
                    free_bytes: 8_192_000,
                }],
                filesystems_truncated: true,
                interfaces: vec![v1::SystemStatusInterface {
                    name: "eth0".into(),
                    received_bytes: 1024,
                    transmitted_bytes: 2048,
                }],
                interfaces_truncated: false,
                processes: vec![v1::SystemStatusProcess {
                    pid: 1,
                    parent_pid: 0,
                    name: "init".into(),
                    resident_bytes: 1_048_576,
                    virtual_bytes: 2_097_152,
                    status: "S".into(),
                    elapsed_seconds: 1200,
                    cpu_percent_hundredths: Some(50),
                }],
                processes_truncated: false,
                temperatures: vec![v1::SystemStatusTemperature {
                    name: "/sys/class/thermal/thermal_zone0/temp".into(),
                    millidegrees_celsius: 42_000,
                }],
            })),
        ),
    ] {
        assert_frame(values, name, payload);
    }
}
