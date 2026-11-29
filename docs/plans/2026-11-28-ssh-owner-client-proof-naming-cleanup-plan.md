# SSH owner client: retire "proof" and "dev" naming

**Date:** 28 November 2026
**Status:** Proposed (parked). Scheduled after the user's local test-and-fix round, before `v0.4.1-beta.3`; may slip to after S4 if the user wants `beta.3` to match what they tested exactly.
**Owner:** bigbud agent (on the user's go-ahead)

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
- Git history follows every file (renames via `git mv`, kept as pure renames).
- Every documentation and ledger link still resolves, so the S4 evidence trail stays intact.
- Zero behaviour change: no wire, schema or runtime difference.

## Non-Goals

- No refactoring, splitting or logic changes in the same commit.
- No wire changes: protocol field numbers, verb numbers and error codes stay as they are.
- No renaming of genuinely dev-only or fixture code (the dev picker sandbox, test fixtures, harnesses), except where the name is misleading.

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

## Phases

### Phase 1: Choose names and inventory (no edits)

- Propose the new prefix to the user. Recommended: `sshOwnerClient.*` for `sshOwnerPickerProof.*` (for example `sshOwnerClient.codec.workspace.ts`, `sshOwnerClient.terminalAdapter.ts`), and `wsSshOwner.*` for the production `wsSshOwnerDev.*` files.
- Sort every match into production, genuinely proof or fixture, or dev-only. Only production names change.
- Re-count right before starting, since other work may add files.

### Phase 2: File renames (one commit)

- `git mv` each file, with no content edits in the same step, so Git sees pure renames.
- Update imports, `vi.mock` paths, and any dynamic import strings.
- Update the structural checker's `rules.ts` and `allowlist.json`.
- Keep every file at 400 lines or fewer (renames don't change length).

### Phase 3: Identifier and type names (same or a following commit)

- Rename exported TS identifiers containing `PickerProof` or `Proof`, where they denote production code.
- Optional, decided in Phase 1: rename the `Proof*` protocol message types (for example `ProofWorkspaceRead` → `WorkspaceRead`). Field numbers stay the same, so the wire is unchanged, but generated Rust and TS names and the golden cases change. Regenerate goldens and verify-rust vectors and confirm the bytes are identical.

### Phase 4: Docs and evidence links

- Update links in the plans and ledger listed above, and in `protocol/ssh-owner/*.md`. Add a short ledger entry recording the rename commit and the old-to-new mapping, so older evidence entries stay traceable.

## Risks And Decision Gates

- **Conflicts with active work.** It touches most of the SSH client, so run it only when no other lane is editing those files (after the user's test-and-fix round).
- **Broken evidence trail.** A missed doc link breaks S4 evidence. Mitigation: a link check over `docs/plans` and `protocol/ssh-owner`, plus the old-to-new mapping in the ledger.
- **Release timing.** Doing it before `beta.3` means the beta carries the right names, but the beta then differs from the tested build by a rename. The user decides.
- **Gate:** the user approves the new names (Phase 1) before Phase 2 starts.

## Testing And Validation

- Server, web and contracts `tsc --noEmit` (server with an 8 GiB heap).
- `oxfmt --check` and `oxlint` on an explicit list of the renamed and edited files.
- Focused server vitest over the renamed client, codec and terminal files.
- Structural checker tests and `verify.ts`.
- If Phase 3 renames protocol types: protocol goldens (`--config protocol/ssh-owner/vitest.config.ts`), verify-rust `goldens` and `grant_admission`, and a byte-identical comparison of `v1.golden.frames`.
- Rust: rustfmt, clippy and scoped tests for `bigbud-ssh-owner`, if any Rust names change.
- A link check over the updated docs.
- No repo-wide checks without the user's approval; never `bun test`.

## Acceptance Criteria

- `git ls-files | grep -c sshOwnerPickerProof` is 0, and no production file is named `*SshOwnerDev*`.
- `git log --follow` shows full history for a sample of renamed files.
- All focused checks above pass, and golden frames are byte-identical.
- Every doc and ledger link resolves; the ledger records the mapping.
- The diff contains renames and name updates only.

## Open Questions

1. The new prefix: `sshOwnerClient.*` (recommended) or something else?
2. Rename the `Proof*` protocol message types too (Phase 3, optional)?
3. Before `beta.3` (recommended) or after S4?
