#![allow(clippy::expect_used)]

use std::collections::HashSet;

use super::{FileSelection, LARGE_FILE_BYTES, choose_requests};

fn files(sizes: &[u64]) -> Vec<FileSelection> {
    sizes
        .iter()
        .enumerate()
        .map(|(index, size)| (index as u32, 1, 0, Vec::new(), *size))
        .collect()
}

#[test]
fn five_small_files_schedule_four_then_one_when_a_slot_frees() {
    let all = files(&[10, 20, 30, 40, 50]);
    let initial = choose_requests(all.clone(), &HashSet::new(), 4);
    assert_eq!(
        initial.iter().map(|item| item.0).collect::<Vec<_>>(),
        [0, 1, 2, 3]
    );
    let in_flight = initial.iter().map(|item| item.0).collect();
    let next = choose_requests(all, &in_flight, 1);
    assert_eq!(next.iter().map(|item| item.0).collect::<Vec<_>>(), [4]);
}

#[test]
fn large_files_are_exclusive_and_take_one_slot() {
    let all = files(&[10, LARGE_FILE_BYTES + 1, 20]);
    let initial = choose_requests(all.clone(), &HashSet::new(), 4);
    assert_eq!(
        initial.iter().map(|item| item.0).collect::<Vec<_>>(),
        [0, 2]
    );
    let in_flight = initial.iter().map(|item| item.0).collect();
    assert!(choose_requests(all.clone(), &in_flight, 2).is_empty());
    assert_eq!(
        choose_requests(files(&[LARGE_FILE_BYTES + 1]), &HashSet::new(), 4)
            .iter()
            .map(|item| item.0)
            .collect::<Vec<_>>(),
        [0]
    );
}
