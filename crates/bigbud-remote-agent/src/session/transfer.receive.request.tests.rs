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

#[test]
fn a_freed_slot_does_not_visit_the_rest_of_a_large_tree() {
    let mut visited = 0;
    let all = files(&[10; 1_000]);
    let chosen = choose_requests(
        all.into_iter().inspect(|_| visited += 1),
        &HashSet::from([0, 1, 2]),
        1,
    );
    assert_eq!(chosen.iter().map(|item| item.0).collect::<Vec<_>>(), [3]);
    assert_eq!(visited, 4);
}

#[test]
fn full_slots_choose_nothing() {
    let all = files(&[10, LARGE_FILE_BYTES + 1]);
    assert!(choose_requests(all, &HashSet::from([7]), 0).is_empty());
}
