use super::{roll, weak_checksum};

#[test]
fn weak_checksum_matches_the_two_sums() {
    assert_eq!(weak_checksum(&[1, 2, 3]), 0x000a_0006);
    assert_eq!(weak_checksum(&[]), 0);
}

#[test]
fn rolling_update_matches_recomputed_windows() {
    let bytes = b"abcdefghijk";
    for offset in 0..bytes.len().saturating_sub(4) {
        let window = bytes.get(offset..offset + 4).expect("window bounds");
        let outgoing = *window.first().expect("non-empty window");
        let incoming = *bytes.get(offset + 4).expect("next byte");
        let moved = roll(weak_checksum(window), outgoing, incoming, window.len());
        let expected = weak_checksum(bytes.get(offset + 1..offset + 5).expect("next window"));
        assert_eq!(moved, expected);
    }
}
