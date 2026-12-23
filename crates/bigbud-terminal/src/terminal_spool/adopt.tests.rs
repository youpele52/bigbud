//! A spool continued by the next program of an upgraded host.

use std::fs;
use std::io::Write;
use std::time::Duration;

use super::layout::META_FILE;
use super::store_tests::{small_limits, spool_dir, temp_root};
use super::{AppendOutcome, SpoolContinuity, SpoolStore, SpoolWriter};

const WAIT: Duration = Duration::from_secs(5);

fn append(writer: &SpoolWriter, sequences: std::ops::RangeInclusive<u64>) {
    for sequence in sequences {
        let bytes = format!("line {sequence:04}\r\n");
        assert_eq!(
            writer.append(sequence, bytes.as_bytes()),
            AppendOutcome::Queued
        );
        // The test queue is small; let the writer thread keep up.
        if sequence % 16 == 0 {
            writer.flush(WAIT).unwrap();
        }
    }
}

#[test]
fn continues_the_same_spool_without_a_gap_across_rotations() {
    // From a nearly empty segment to several rotations, the switch lands anywhere.
    for switch_at in [1_u64, 20, 39, 40, 41, 60, 100] {
        let root = temp_root(&format!("adopt-{switch_at}"));
        let before = SpoolStore::open(&root, small_limits()).unwrap();
        let writer = before.writer("pty-1", 1_000).unwrap();
        append(&writer, 1..=switch_at);
        writer.flush(WAIT).unwrap();
        // The old program never closes its writer; `exec` simply ends it.
        let after = SpoolStore::open(&root, small_limits()).unwrap();
        let report = after.sweep_except(2_000, &["pty-1".to_owned()]).unwrap();
        assert!(report.lost.is_empty());
        let adopted = after.adopt_writer("pty-1", switch_at).unwrap();
        assert_eq!(
            adopted.append(switch_at, b"again"),
            AppendOutcome::OutOfOrder
        );
        append(&adopted, switch_at + 1..=switch_at + 10);
        adopted.flush(WAIT).unwrap();
        let cold = after.read_cold("pty-1").unwrap();
        assert_eq!(cold.chunks.last().unwrap().sequence, switch_at + 10);
        assert!(
            cold.chunks
                .windows(2)
                .all(|pair| pair[1].sequence == pair[0].sequence + 1),
            "gap after switching at {switch_at}"
        );
        if cold.chunks.first().unwrap().sequence == 1 {
            assert_eq!(cold.continuity, SpoolContinuity::Full);
        }
        drop(adopted);
        drop(writer);
        let _ = fs::remove_dir_all(root.parent().unwrap());
    }
}

#[test]
fn a_checkpoint_taken_before_the_switch_still_covers_the_spool() {
    let root = temp_root("adopt-checkpoint");
    let store = SpoolStore::open(&root, small_limits()).unwrap();
    let writer = store.writer("pty-1", 1_000).unwrap();
    append(&writer, 1..=5);
    writer.checkpoint(5, b"screen".to_vec()).unwrap();
    writer.flush(WAIT).unwrap();
    let next = SpoolStore::open(&root, small_limits()).unwrap();
    let adopted = next.adopt_writer("pty-1", 5).unwrap();
    assert!(!adopted.checkpoint_wanted());
    append(&adopted, 6..=7);
    adopted.flush(WAIT).unwrap();
    let cold = next.read_cold("pty-1").unwrap();
    assert_eq!(cold.checkpoint.unwrap().through_sequence, 5);
    assert_eq!(cold.chunks.len(), 2);
    assert_eq!(cold.continuity, SpoolContinuity::Full);
    drop((adopted, writer));
    let _ = fs::remove_dir_all(root.parent().unwrap());
}

#[test]
fn a_spool_that_cannot_be_continued_exactly_is_refused() {
    let root = temp_root("adopt-refuse");
    let store = SpoolStore::open(&root, small_limits()).unwrap();
    let writer = store.writer("pty-1", 1_000).unwrap();
    append(&writer, 1..=3);
    writer.flush(WAIT).unwrap();
    let next = SpoolStore::open(&root, small_limits()).unwrap();
    assert!(next.adopt_writer("pty-1", 4).is_err(), "a missing chunk");
    assert!(next.adopt_writer("pty-2", 3).is_err(), "no such spool");
    let dir = spool_dir(&root, "pty-1");
    let mut segment = fs::OpenOptions::new()
        .append(true)
        .open(dir.join("seg-0.raw"))
        .unwrap();
    segment.write_all(&[0xB5, 1, 2]).unwrap();
    assert!(next.adopt_writer("pty-1", 3).is_err(), "a torn record");
    fs::remove_file(dir.join(META_FILE)).unwrap();
    assert!(next.adopt_writer("pty-1", 3).is_err(), "no metadata");
    drop(writer);
    let _ = fs::remove_dir_all(root.parent().unwrap());
}
