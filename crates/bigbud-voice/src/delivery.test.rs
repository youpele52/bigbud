use super::*;
use std::cell::{Cell, RefCell};
use std::collections::VecDeque;

struct Probe {
    capture: i32,
    watch: i32,
    checks: RefCell<VecDeque<i32>>,
    waits: RefCell<VecDeque<i32>>,
    stage: i32,
    post: i32,
    consumed: bool,
    restored: bool,
    writes: Cell<u32>,
    posts: Cell<u32>,
    restores: Cell<u32>,
}
impl Default for Probe {
    fn default() -> Self {
        Self {
            capture: 1,
            watch: 1,
            checks: RefCell::default(),
            waits: RefCell::new([1].into()),
            stage: 1,
            post: 1,
            consumed: true,
            restored: true,
            writes: Cell::new(0),
            posts: Cell::new(0),
            restores: Cell::new(0),
        }
    }
}
impl Target for Probe {
    fn capture(&self) -> i32 {
        self.capture
    }
    fn watch(&self) -> i32 {
        self.watch
    }
    fn check(&self) -> i32 {
        self.checks.borrow_mut().pop_front().unwrap_or(1)
    }
    fn wait_input(&self, _: u32) -> i32 {
        self.waits.borrow_mut().pop_front().unwrap_or(0)
    }
    fn stage(&self, text: &str) -> i32 {
        assert_eq!(text, "café\nline");
        self.writes.set(self.writes.get() + 1);
        self.stage
    }
    fn post(&self) -> i32 {
        self.posts.set(self.posts.get() + 1);
        self.post
    }
    fn settle(&self) -> bool {
        self.consumed
    }
    fn restore(&self) -> bool {
        self.restores.set(self.restores.get() + 1);
        self.restored
    }
}
fn test(probe: Probe, status: &str, staged: u32, posted: u32) {
    let mut output = vec![];
    let data = b"\0\0\0\x0acaf\xc3\xa9\nline";
    assert_eq!(run(&probe, &data[..], &mut output), status);
    if probe.capture == 1 {
        assert_eq!(output, b"ready-v2\n")
    } else {
        assert!(output.is_empty())
    }
    assert_eq!(probe.writes.get(), staged);
    assert_eq!(probe.posts.get(), posted);
    assert_eq!(probe.restores.get(), staged);
}
#[test]
fn rejects_malformed_unbounded_and_empty_frames() {
    for data in [
        &b"\0\0"[..],
        b"\0\0\0\0",
        b"\0\0\0\x02A",
        b"\0\0\0\x01\xff",
        b"\0\0\0\x02a\0",
        b"\0\x01\0\x01",
        b"\0\0\0\x01 ",
    ] {
        assert!(frame(data).is_none());
    }
    let mut data = (MAX_BYTES as u32).to_be_bytes().to_vec();
    data.extend(vec![b'x'; MAX_BYTES]);
    assert_eq!(frame(&data[..]).unwrap().len(), MAX_BYTES);
}
#[test]
fn current_destination_gets_one_paste_after_modifier_release() {
    test(
        Probe {
            checks: RefCell::new([MODIFIERS, MODIFIERS, READY, READY].into()),
            ..Probe::default()
        },
        "posted",
        1,
        1,
    );
    test(
        Probe {
            checks: RefCell::new([MODIFIERS; 151].into()),
            ..Probe::default()
        },
        "modifiers",
        0,
        0,
    );
    test(
        Probe {
            checks: RefCell::new([MODIFIERS; 65].into()),
            ..Probe::default()
        },
        "posted",
        1,
        1,
    );
}
#[test]
fn secure_or_lost_never_posts_and_rolls_back_if_needed() {
    test(
        Probe {
            capture: SECURE,
            ..Probe::default()
        },
        "secure",
        0,
        0,
    );
    test(
        Probe {
            capture: 0,
            ..Probe::default()
        },
        "unavailable",
        0,
        0,
    );
    test(
        Probe {
            watch: SECURE,
            waits: RefCell::new([0].into()),
            ..Probe::default()
        },
        "secure",
        0,
        0,
    );
    test(
        Probe {
            checks: RefCell::new([READY, SECURE].into()),
            ..Probe::default()
        },
        "secure",
        1,
        0,
    );
    test(
        Probe {
            checks: RefCell::new([READY, SECURE].into()),
            restored: false,
            ..Probe::default()
        },
        "secure-restore-failed",
        1,
        0,
    );
    test(
        Probe {
            checks: RefCell::new([READY, 0].into()),
            ..Probe::default()
        },
        "lost",
        1,
        0,
    );
    test(
        Probe {
            waits: RefCell::new([1, 0, -1].into()),
            ..Probe::default()
        },
        "lost",
        1,
        0,
    );
    test(
        Probe {
            waits: RefCell::new([1, 1].into()),
            ..Probe::default()
        },
        "lost",
        0,
        0,
    );
}
#[test]
fn no_replay_or_skipped_restore_on_failure() {
    test(
        Probe {
            capture: PERMISSION,
            ..Probe::default()
        },
        "permission",
        0,
        0,
    );
    for (stage, reason) in [
        (PERMISSION, "permission"),
        (CLIPBOARD, "clipboard"),
        (MODIFIERS, "modifiers"),
    ] {
        test(
            Probe {
                stage,
                ..Probe::default()
            },
            reason,
            1,
            0,
        );
    }
    for (post, reason) in [
        (PARTIAL, "uncertain"),
        (BLOCKED, "blocked"),
        (TOO_LONG, "too-long"),
    ] {
        test(
            Probe {
                post,
                ..Probe::default()
            },
            reason,
            1,
            1,
        );
    }
    test(
        Probe {
            stage: 0,
            ..Probe::default()
        },
        "lost",
        1,
        0,
    );
    test(
        Probe {
            post: 0,
            ..Probe::default()
        },
        "lost",
        1,
        1,
    );
    test(
        Probe {
            consumed: false,
            ..Probe::default()
        },
        "uncertain",
        1,
        1,
    );
    test(
        Probe {
            restored: false,
            ..Probe::default()
        },
        "restore-failed",
        1,
        1,
    );
}
