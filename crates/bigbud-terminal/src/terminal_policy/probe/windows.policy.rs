use super::{MAX_TREE_PROCESSES, SHELL_NAMES};
use std::collections::{HashMap, HashSet};

pub(super) fn shell_only(
    root: u32,
    assigned: u32,
    ids: &[usize],
    mut image: impl FnMut(u32) -> Option<String>,
) -> bool {
    root != 0
        && assigned as usize == ids.len()
        && ids.contains(&(root as usize))
        && ids.iter().all(|&id| {
            let Ok(pid) = u32::try_from(id) else {
                return false;
            };
            pid != 0
                && image(pid).is_some_and(|name| {
                    let lower = name.to_ascii_lowercase();
                    lower.strip_suffix(".exe").is_some_and(|stem| {
                        matches!(stem, "cmd" | "powershell") || SHELL_NAMES.contains(&stem)
                    })
                })
        })
}

// Only open processes in the requested trees. A recycled parent PID can introduce cycles.
pub(super) fn tree_bytes(
    root: u32,
    children: &HashMap<u32, Vec<u32>>,
    mut rss: impl FnMut(u32) -> Option<u64>,
) -> Option<u64> {
    let mut pending = vec![root];
    let mut seen = HashSet::new();
    let mut total = 0u64;
    while let Some(pid) = pending.pop() {
        if !seen.insert(pid) {
            return None;
        }
        total = total.checked_add(rss(pid)?)?;
        if let Some(next) = children.get(&pid) {
            if seen.len() + pending.len() + next.len() > MAX_TREE_PROCESSES {
                return None;
            }
            pending.extend(next);
        }
    }
    Some(total)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_complete_shell_job_can_be_idle() {
        let shell = |pid| {
            Some(String::from(if pid == 1 {
                "CMD.EXE"
            } else {
                "PowerShell.exe"
            }))
        };
        assert!(shell_only(1, 2, &[1, 2], shell));
        assert!(!shell_only(1, 2, &[1], shell));
        assert!(!shell_only(1, 1, &[2], shell));
        assert!(!shell_only(1, 0, &[], shell));
        assert!(!shell_only(1, 1, &[1], |_| Some("ssh.exe".into())));
        for other in [None, Some("pwsh.exe.bak".into()), Some("git.exe".into())] {
            assert!(!shell_only(1, 2, &[1, 2], |pid| if pid == 1 {
                shell(pid)
            } else {
                other.clone()
            }));
        }
    }

    #[test]
    fn tree_requires_complete_bounded_observations() {
        let mut children = HashMap::from([(1, vec![2, 3]), (2, vec![4])]);
        assert_eq!(tree_bytes(1, &children, |pid| Some(pid.into())), Some(10));
        assert_eq!(
            tree_bytes(1, &children, |pid| (pid != 4).then_some(1)),
            None
        );
        children.insert(4, vec![1]);
        assert_eq!(tree_bytes(1, &children, |_| Some(1)), None);
        children.insert(1, vec![2; MAX_TREE_PROCESSES]);
        assert_eq!(tree_bytes(1, &children, |_| Some(1)), None);
    }
}
