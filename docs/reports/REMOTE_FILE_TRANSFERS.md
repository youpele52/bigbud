# Remote file transfers

> **Qualification status: pending.** This guide describes the intended transfer behavior, not a release qualification claim. Live external M3 checks, Direct SSH M4 checks, packaged Finder checks, and S4 acceptance remain incomplete. See the [qualification matrix](REMOTE_FILE_TRANSFER_QUALIFICATION.md).

bigbud's remote transfer implementation uses its built-in Rust transfer engine when both ends support the transfer agent. It does not depend on a system `rsync` executable. Transfers are verified with SHA-256 and published without replacing an existing entry; a collision is given a new name. Open **Transfers** in the chat header to see progress and pause, resume, or cancel jobs where the route permits it. The badge counts unfinished transfers. A downloaded file can be dragged from the tray only after it has been published and is still present.

## Supported routes and limits

- Agent-backed transfers use the built-in engine for resumable file and folder transfers. A folder or large file dropped onto a remote terminal goes into a private directory under the remote user’s home, not into the project.
- Hosts without the agent use the [Direct SSH fallback](DIRECT_SSH_TRANSFER_LIMITS.md): chunked transfers, no delta optimization, and a 256 MiB per-file limit. Install the agent for larger files. The fallback has bounded production-owner coverage, not full platform qualification.
- Browser uploads use a server-mediated route. Browser folder downloads are not supported.
- Remote-to-remote transfer is unavailable.

Actual availability depends on the selected target, connection, and installed build. Do not treat this guide as evidence that any route has passed live or packaged qualification.

## Cleanup

Use the application's **Remove bigbud transfer files** action to remove eligible bigbud-managed transfer data. Review the confirmation before proceeding. Active or paused transfer data that must be retained for resume is not removed by this action. See [Removing bigbud transfer files](REMOVE_BIGBUD_TRANSFER_FILES.md).
