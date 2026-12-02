# Direct SSH transfer limits

> **Qualification status: pending.** Direct SSH M4 still requires user-run Debian 13 and Alpine A8-2 checks; neither target has a verified result. One reported invocation was rejected by local descriptor validation (`host` and `user`) before connecting, so it did not test remote patch semantics. Coding is proceeding at user direction, but this page does not claim the route is complete or qualified. See the [release qualification matrix](REMOTE_FILE_TRANSFER_QUALIFICATION.md).

The Direct SSH fallback is for a remote host that does not have the bigbud transfer agent. The route is implemented locally but remains unqualified while A8-2 is unverified. It uses chunked owner operations and has no delta optimization.

- Planned maximum size: 256 MiB per file. Larger files will be refused; installing the bigbud agent is intended for the agent-backed route.
- File and multi-file folder uploads persist per-file owner `upload_id` checkpoints and verify completed staged files before skipping them; a private marker reconciles folder U1 publication after a crash. This is locally implemented and tested, but not live-qualified.
- The planned route will not invoke or require a host `rsync` executable.

Availability and behavior remain unqualified until M4 implementation is complete, both Debian 13 and Alpine A8-2 entry checks pass, and evidence is recorded. Packaged Finder verification and S4 acceptance are also still pending.
