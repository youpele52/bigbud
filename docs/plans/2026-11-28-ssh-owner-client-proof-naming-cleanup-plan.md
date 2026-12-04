# SSH owner client: retire "proof" and "dev" naming

**Date:** 28 November 2026
**Status:** Implemented (30 November 2026) in `ff9dd5db96`. `sshOwnerPickerProof.*` → `sshOwnerClient.*` and `wsSshOwnerDev.*` → `wsSshOwner.*` (260 tracked renames); the production `Proof*` protocol message types are renamed (none remain in `protocol/ssh-owner/*.proto`). Only seven fixture/test-utility files keep the old prefix by design. Focused checks passed: oxfmt/oxlint, rustfmt, 400-line limit, tsc for contracts/shared/web/server, clippy for the owner, agent and protocol crates, protocol goldens and verify-rust goldens + grant_admission.
**Owner:** bigbud agent (on the user's go-ahead)

**Review baseline:** branch `feat/ssh-rust-only`, commit `4568d2385e06f895a377b60ae4ca781213f2c0f1`; the plan had uncommitted decision updates. Revalidate the inventory, destination collisions and active work immediately before implementation, and again if the relevant files or branch change.

## Summary

The production TypeScript client of the Rust SSH owner still carries names from its proof-of-concept phase: 254 files are named `sshOwnerPickerProof.*`, a few production files are named `*SshOwnerDev*`, and many protocol messages are named `Proof*`. The code is production code since W7 (`dd28a7c876`). This plan renames it to production names in one mechanical, behaviour-free change so readers, reviewers and agents don't mistake the production client for throwaway proof code.

## Related Work

- [Finish-line plan](2026-11-25-rust-ssh-ownership-finish-line-plan.md): W7 promoted the `proof_*` wire verbs to production names; this plan finishes the same cleanup for file and type names.
- [S4 cutover design](2026-11-23-rust-ssh-ownership-s4-cutover-design.md) and the [structural checker](../../protocol/ssh-owner/release-evidence/structural/) (rules and allowlist reference file paths).
- [S0 ledger](2026-11-22-rust-ssh-ownership-s0-ledger.md): the evidence authority; it links many of these files.

## Problem

- "Proof" signals an experiment. A maintainer, an S4 reviewer or an AI agent can reasonably conclude these files are safe to delete or ignore, or that a "real" client lives elsewhere.
- The names now disagree with the protocol: W7 renamed the wire verbs to production names and retired the superseded `proof_*` variants, but files and many message types kept the old prefix.
- The longer it waits, the more code is built on the old names.

## Goals

- No production file, type or helper is named "proof", "picker proof" or "dev" unless it is genuinely proof, fixture or dev-only code.
- Preserve traceable file history; review Git rename detection and representative history after the change.
- Every documentation and ledger link still resolves, so the S4 evidence trail stays intact.
- Zero runtime or encoded-wire behaviour change. Production message names and their generated APIs and descriptors change as a consequence of the approved rename; byte-level compatibility is required.

## Non-Goals

- No unrelated refactoring or logic changes. If an affected source or test file exceeds 400 lines, split it by concern as required by repository instructions and document that necessary exception.
- Preserve protobuf field and oneof names, field numbers and types, enum names and values, verb numbers, error codes, package names and serialization behavior. For example, keep the `proof_workspace_readiness` field name. Renaming a message changes descriptor and generated source names; consumers must be updated together, and descriptor or generated-source compatibility is not promised.
- No renaming of genuinely dev-only or fixture code (the dev picker sandbox, test fixtures, harnesses), except where the name is misleading.
- Preserve runtime operation `kind` discriminator strings, including `proofTerminalCwd` and `proofWorkspaceRead`; the cleanup renames file/type/message surfaces without changing runtime dispatch identifiers. New owner errors use `SshOwnerClientOwnerError`, while error classification continues accepting the legacy `PickerProofOwnerError` name for compatibility.

## Current State

Counted on 28 November 2026 at `5a76d1ca31`:

| Name                                   | Files named               | Files referencing it |
| -------------------------------------- | ------------------------- | -------------------- |
| `sshOwnerPickerProof`                  | 254 (131 code, 123 tests) | 371                  |
| `wsSshOwnerDev`                        | 10                        | 16                   |
| `sshOwnerDev`                          | 3                         | 14                   |
| `ProofWorkspace*` (TS/Rust type names) | —                         | 110                  |
| `proof_` (identifiers, comments)       | —                         | 109                  |

- Biggest groups of `sshOwnerPickerProof.*` files: `client.*` (76), `codec.*` (70), `terminalAdapter.*` (12), `workspace.*` (5), `workspaceMode.*` (4).
- Protocol message types named `Proof*` exist in `protocol/ssh-owner/v1.proto` (27) and the per-area `.proto` files (about 90 in total).
- Docs linking the files: the ledger, profiles, workspace contracts, S3/S4 backlog, cutover design, finish-line plan, Build A/E7 plan, plus `protocol/ssh-owner/MANUAL-TEST.md` and `README.md`.
- `wsSshOwnerDev.*` holds production workspace code (for example `wsSshOwnerDev.workspace.ts`, `wsSshOwnerDev.workspace.guarded.ts`), not only dev selection.

## Implementation steps

1. Confirm that no other lane is editing affected SSH client files and that the user's test-and-fix round is complete. Recount tracked names and references, including production `sshOwnerDev`, `wsSshOwnerDev`, `PickerProof`, `Proof` and `proof_` identifiers. Classify production, genuine proof, fixture and dev-only uses; record retained exceptions with reasons. Map every production old name to its new name, including non-exported helpers, and check destination collisions before edits. Preserve genuinely dev-only and fixture names unless they are misleading, as decided below.
2. Save a byte-for-byte baseline of the tracked golden frames outside the working tree before changes. Rename mapped files with `git mv`, then update imports, mocks, dynamic imports, identifiers and all affected consumers. Rename production `Proof*` protobuf messages and generated-code references, preserving the compatibility boundary above. Update checker rules and allowlists where they actually reference renamed paths.
3. Update current documentation links and references across the repository, including the ledger and protocol documents. Preserve historical evidence claims and clearly distinguish historical names from current links. Add a concise ledger entry describing the mapping and how to trace it; do not attempt to include the hash of the commit containing that entry.
4. Review the complete diff for behavior changes, name collisions and unintended changes. Inspect Git's detected renames and check representative histories; `git mv` alone does not guarantee rename detection. Prepare one standalone change containing the renames, dependent updates and evidence mapping. Obtain fresh user approval before committing; a commit approval does not approve broad checks.

## Risks and recovery

- **Concurrent work:** stop before edits if another lane owns affected files; repeat the inventory after it finishes.
- **Evidence:** validate updated links and record the mapping so historical entries remain traceable.
- **Release:** this precedes `beta.3`, so verify the renamed build with the checks below rather than treating earlier build results as validation of this change. If validation fails, fix the rename or revert the standalone change before release; do not claim earlier tests cover it.
- **Compatibility:** protobuf message names and descriptors change even though the wire bytes do not. Keep field names and numbers unchanged and update all in-repository generated API consumers together.

## Testing and validation

- Derive an explicit changed-file list from the final diff, including both sides of renames. Check every added or materially edited source and test file against the 400-line limit; use explicit paths for `oxfmt --check` and `oxlint`. Run focused documentation formatting and check each changed document's local links, including anchors where supported; report pre-existing broken links separately.
- Run configured server, web and contracts package typechecks, using an 8 GiB heap for the server if needed. Run focused server Vitest tests selected from renamed files and their import consumers, including affected client, codec, terminal, workspace, WebSocket, remote-agent and peer-orchestration groups. Record the exact selections and any environment-dependent tests not run.
- Run structural checker tests and its verification command. Run protocol golden tests and the isolated verify-rust `goldens` and `grant_admission` tests using the commands in the protocol README. Compare the resulting golden frames byte-for-byte with the saved pre-change baseline; do not regenerate away a difference.
- Run rustfmt, Clippy and relevant tests scoped to affected Rust crates, including `bigbud-ssh-owner` and the isolated verifier as applicable. Report platform or fixture limitations without claiming those checks passed.
- No full-suite or repository-/workspace-wide formatting, lint, type, test or length checks without prior user approval. Never run `bun test`.

## Acceptance criteria

- The inventory accounts for all old-name matches: production names are migrated and retained genuine dev, proof and fixture exceptions are listed with reasons. No production file retains a misleading `sshOwnerPickerProof`, `wsSshOwnerDev` or `sshOwnerDev` name.
- The mapping and updated evidence links are recorded; changed local links resolve. Representative renamed files retain traceable history as shown by Git's rename and history inspection.
- Required focused checks pass, with scope and any limitations reported. Golden frames match the pre-change baseline byte-for-byte, and preserved protobuf fields, numbers, enums and serialization behavior have not changed.
- The diff contains the planned renames and dependent name updates, documentation and any required file-length splits, with no unrelated behavior changes. The change is ready for a separately approved commit.

## Decisions (user, 29 November 2026)

1. **Prefix:** `sshOwnerPickerProof.*` → `sshOwnerClient.*`; production `wsSshOwnerDev.*` → `wsSshOwner.*`. Genuinely dev-only or fixture files keep their names.
2. **Protocol types:** Phase 3 is in scope. Rename the production `Proof*` message types (e.g. `ProofWorkspaceRead` → `WorkspaceRead`) with field numbers unchanged; regenerated goldens and verify-rust vectors must be byte-identical.
3. **Timing:** before `v0.4.1-beta.3`, as one standalone rename-only change, after a fresh count (the 28 Nov counts are stale; E4c–E4e, search and unreachable-host commits added files).

## Open Questions

None. All three were answered above.
