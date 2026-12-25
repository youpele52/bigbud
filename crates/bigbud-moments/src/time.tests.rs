use time::macros::datetime;

use super::*;
use crate::test_support::local_window;

#[test]
fn parses_utc_and_local_fixed_formats() {
    assert_eq!(
        parse_utc("2027-01-01T00:00:00Z"),
        Ok(datetime!(2027-01-01 00:00:00 UTC))
    );
    assert_eq!(
        parse_local("2027-01-02T23:59:59"),
        Ok(datetime!(2027-01-02 23:59:59))
    );
}

#[test]
fn rejects_other_shapes_and_impossible_dates() {
    for value in [
        "2027-01-01T00:00:00",
        "2027-01-01T00:00:00+01:00",
        "2027-01-01T00:00:00.5Z",
        "+2027-01-01T00:00:00Z",
        "2027-1-01T00:00:00Z",
        "2027-01-01 00:00:00Z",
    ] {
        assert!(parse_utc(value).is_err(), "{value}");
    }
    assert!(parse_local("2027-01-01T00:00:00Z").is_err());
    assert!(parse_local("2027-02-30T00:00:00").is_err());
    assert!(parse_local("2027-01-01T24:00:00").is_err());
    assert!(parse_utc("2027-01-01T00:00:60Z").is_err());
    assert!(parse_local("2028-02-29T00:00:00").is_ok());
}

#[test]
fn formats_utc_without_subseconds() {
    let instant = datetime!(2027-01-01 01:02:03.456 +01:00);
    assert_eq!(format_utc(instant), Ok("2027-01-01T00:02:03Z".to_owned()));
}

#[test]
fn local_windows_compare_against_the_wall_clock() {
    let window = local_window("2027-01-01T00:00:00", Some("2027-01-01T23:59:59"));
    // 00:30 in Tokyo is still 2026 in UTC, but the wall clock is inside.
    assert!(window_contains(
        &window,
        &Now::at(datetime!(2027-01-01 00:30:00 +09:00))
    ));
    assert!(!window_contains(
        &window,
        &Now::at(datetime!(2026-12-31 23:30:00 +09:00))
    ));
    // Both ends are inclusive.
    assert!(window_contains(
        &window,
        &Now::at(datetime!(2027-01-01 23:59:59 -05:00))
    ));
}

#[test]
fn open_ended_windows_never_end() {
    let window = local_window("2027-01-01T00:00:00", None);
    assert!(window_contains(
        &window,
        &Now::at(datetime!(2099-01-01 00:00:00 UTC))
    ));
    assert_eq!(
        window_ended_everywhere(&window, datetime!(2099-01-01 00:00:00 UTC)),
        Ok(false)
    );
}

#[test]
fn local_windows_end_only_once_past_everywhere() {
    let window = local_window("2027-01-01T00:00:00", Some("2027-01-02T00:00:00"));
    assert_eq!(
        window_ended_everywhere(&window, datetime!(2027-01-02 12:00:00 UTC)),
        Ok(false)
    );
    assert_eq!(
        window_ended_everywhere(&window, datetime!(2027-01-02 14:00:01 UTC)),
        Ok(true)
    );
}
