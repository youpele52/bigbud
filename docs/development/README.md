# Development documentation

- [Architecture](./architecture.md) — current client/server/provider and orchestration boundaries.
- [Codebase glossary](./encyclopedia.md) — terminology and source references.
- [Runtime modes](./runtime-modes.md) — access-mode semantics and provider-specific caveats.
- [Command reference](../COMMANDS.md) — Bun scripts, just aliases and focused checks. See [development scripts](./scripts.md) for ports and desktop artifacts.
- [Rust workspace guidance](../../crates/AGENTS.md) — crate boundaries, protocol constraints and scoped Rust checks.
- [Browser tests](./browser-tests.md) — focused local UI testing and CI policy.
- [Observability](./observability.md) — logs, trace retention, metrics, and debugging.
- [Release guide](./release.md) — distribution terminology, signing, updates, and certification.
- [Claude integration](./providers-claude.md) — SDK permissions, cancellation, recovery, and opt-in probes.
- [Contributing](./CONTRIBUTING.md) — contribution expectations and pull-request guidance.

For implementation status and outstanding verification, start with the [plans index](../plans/README.md) and [validation records](../validation/README.md). For desktop voice, see the [dictation decisions](../reports/2026-12-14-bigbud-voice-decisions.md) and [shortcut implementation report](../reports/2026-12-14-unified-keybindings-and-hold-to-talk.md).

Product references remain in [KEYBINDINGS.md](../KEYBINDINGS.md), [REMOTE_ACCESS.md](../REMOTE_ACCESS.md), and [THREAD_RETENTION.md](../THREAD_RETENTION.md). The [Rust systems-core umbrella plan](../plans/2026-08-25-rust-systems-core-plan.md) preserves systems ownership and remaining rollout gates.
