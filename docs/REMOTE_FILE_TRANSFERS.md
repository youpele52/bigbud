# Remote file transfers

> **Qualification status: pending.** This guide describes the intended transfer behavior, not a release qualification claim. Live external M3 checks, Direct SSH M4 checks, packaged Finder checks, and S4 acceptance remain incomplete. See the [qualification matrix](REMOTE_FILE_TRANSFER_QUALIFICATION.md).

bigbud's remote transfer implementation uses its built-in Rust transfer engine when both ends support the transfer agent. It does not depend on a system `rsync` executable. Transfers are verified with SHA-256 and published without replacing an existing entry; a collision is given a new name. The transfer panel reports progress and supports pause, resume, and cancel where the selected route permits them.

## Supported routes and limits

- Agent-backed transfers use the built-in engine and are designed for resumable file and folder transfers.
- A planned Direct SSH fallback for hosts without the agent will use chunked owner operations, with no delta transfer and a 256 MiB per-file limit. M4 implementation is gated and has not been completed; do not rely on this route being available in the current build. Installing the agent is intended for larger transfers.
- Browser uploads use a server-mediated route. Browser folder downloads are not supported.
- Remote-to-remote transfer is unavailable.

Actual availability depends on the selected target, connection, and installed build. Do not treat this guide as evidence that any route has passed live or packaged qualification.

## Cleanup

Use the application's **Remove bigbud transfer files** action to remove eligible bigbud-managed transfer data. Review the confirmation before proceeding. Active or paused transfer data that must be retained for resume is not removed by this action. See [Removing bigbud transfer files](REMOVE_BIGBUD_TRANSFER_FILES.md).
