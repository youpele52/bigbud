# Tool update routes, 22 December 2026

Evidence for gate G1 of the [tool updates plan](../plans/2026-12-22-tool-updates-and-repair-threads-plan.md). Every run used a disposable home folder on one Apple silicon Mac and the real worker, driven by `bun run qualify:maintenance`. No personal tool was updated and no account was signed in.

## Results

Each run started from the older version, with closed input. "Interrupted" means the worker was killed while the installer ran; the installer finished and a new worker verified the result. "Failed" means the installer had no network.

| Tool        | Installer     | Older version | Updated to | Interrupted | Failed, old version still works | Enabled |
| ----------- | ------------- | ------------- | ---------- | ----------- | ------------------------------- | ------- |
| Codex       | Homebrew cask | 0.178.0       | 0.179.0    | Passed      | Passed                          | Yes     |
| Claude Code | Vendor        | 2.1.349       | 2.1.355    | Passed      | Passed                          | Yes     |
| Copilot     | Vendor        | 1.0.69        | 1.0.129    | Passed      | Passed                          | Yes     |
| Devin       | Vendor        | 3000.17.27    | 3000.18.2  | Passed      | Passed                          | Yes     |
| Antigravity | Vendor        | 1.6.1         | 1.6.2      | Passed      | Passed                          | Yes     |
| Pi          | Vendor        | 1.10.0        | 1.11.0     | Passed      | Passed                          | Yes     |
| OpenCode    | Vendor        | 2.6.6         | 2.6.7      | Passed      | Passed                          | No      |

### Package managers

The same three runs, with npm, pnpm 12, Bun and Yarn classic. Codex went from 0.178.0 to 0.179.0, Copilot from 1.0.128 to 1.0.129, Pi from 1.10.0 to 1.11.0 and Claude Code from 2.1.354 to 2.1.355.

| Tool        | npm             | pnpm 12            | Bun                 | Yarn            |
| ----------- | --------------- | ------------------ | ------------------- | --------------- |
| Codex       | Passed, enabled | Passed, enabled    | Passed, enabled     | Passed, enabled |
| Copilot     | Passed, enabled | Passed, enabled    | Passed, enabled     | Passed, enabled |
| Pi          | Passed, enabled | Passed, enabled    | Passed, enabled     | Passed, enabled |
| Claude Code | Passed, enabled | Did not start, off | Not recognized, off | Not run, off    |
| OpenCode    | Not run, off    | Not run, off       | Not run, off        | Not run, off    |

- **pnpm 10** updated Codex and Pi and survived an interruption. When the update failed without a network, it removed the working program. bigbud therefore leaves pnpm 10 and older alone.
- **pnpm 11** passed the same three runs with Codex and Pi. Copilot was tested with pnpm 12 only.
- **Claude Code with pnpm 12:** pnpm does not run the package's install script unless the user allows it, so the old and new versions both refused to start. Not tested with the script allowed.
- **Claude Code with Bun:** Bun links the program from a second package that bigbud does not recognize as Claude Code, so it stays check-only.
- **OpenCode** stays off for the same reason as its own installer: bigbud's reconnect is not proven.

In every run that passed:

- the installer, package, source and channel were the same afterwards;
- the watched files were unchanged. These were a shell profile, settings and placeholder login files, or for Codex its settings file only;
- the preview listed only the requested tool;
- nothing asked for input or admin rights.

For OpenCode, a running service was restarted after its update and reported 2.6.7. The route stays off because bigbud's own reconnect was not run against a real restarted service. The repository's live OpenCode tests need an approved clean machine.

## Limits

- Placeholder files stood in for real logins. A real signed-in account was not tested.
- "Interrupted" killed the worker in development. Quitting and crashing a signed, packaged build was not tested.
- Each tool had one real target release, so no new route offers automatic updates.
- CLIProxyAPI was not tested. Its Homebrew download works only in Homebrew's standard location, which holds personal tools on this Mac.
- npm wrote no record of where a global package came from. bigbud accepts npm's own folder layout instead, and refuses a copy whose record or registry setting names another source.
- Claude Code and Devin casks, Muse Code, Intel Macs, Linux and Windows were not tested.
- No run compared a chat's native session ID before and after an update, because that needs a signed-in account. For Codex, Copilot and Antigravity, bigbud saves the session before it stops an idle chat and resumes that session afterwards. Only tests with a stand-in provider cover this. The plan asks for this proof before an in-place route is enabled, so it is still open for those three.
- GitHub CLI, Poppler, Tesseract and standalone oh-my-pi could already be updated from bigbud before this plan. They keep that status and were not run again here. Only their fixtures were tested.
