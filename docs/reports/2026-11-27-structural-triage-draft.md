# Structural checker triage of `apps/server/src` (DRAFT, 27 November 2026)

- **Status:** Draft for reviewer sign-off. No allowlist entry was added; every entry below is a proposal. R1 was decided by the user on 27 November 2026 and is implemented ([R1 decision and results](#r1-decision-and-results-27-november-2026)). R5 was resolved by a rename on 27 November 2026 ([R5 result](#r5-result-27-november-2026)). R2–R4 stay open.
- **Basis:** branch `feat/ssh-rust-only` at `d82dea31ba`, with the uncommitted connection-states lane in the tree. Revalidate if any listed file's SHA-256 prefix changes.
- **Tool:** [structural checker](../../protocol/ssh-owner/release-evidence/structural/README.md) with the checked-in [allowlist](../../protocol/ssh-owner/release-evidence/structural/allowlist.json).
- **Ledger context:** the [S0 ledger](../plans/2026-11-22-rust-ssh-ownership-s0-ledger.md) reported 38 unallowlisted heuristic findings in 7 directories after the W6 pass. That pass named the kind labels, paths, the `GIT_SSH*` denylist and test fixtures, and found no product launch. This draft re-runs the scan and classifies every finding.

## How it was run

`apps/server/src` has more than 5,000 files, which is over the checker's limit, so the scan ran once per top-level directory plus once for the root `*.ts` files:

```sh
for d in apps/server/src/*/; do
  bun run protocol/ssh-owner/release-evidence/structural/verify.ts "$d"
done
bun run protocol/ssh-owner/release-evidence/structural/verify.ts apps/server/src/*.ts
```

## Result

- **Files and findings:** 6,471 files scanned, 64 findings, 19 covered by the existing allowlist, **45 unallowlisted**. That is 7 more than the ledger's 38; the new ones are in `server.sshOwnerBaseline.fixture.ts` (6) and the new `ws/wsRpcHandlers.sshConnectionState.ts` (1).
- **Product SSH launches:** none. No finding is a TypeScript path that starts `ssh`, `ssh-keygen`, `ssh-add`, `ssh-agent` or `ssh-keyscan` in shipped code.
- **True positives fixed in code:** none, because there were no true positives.

| Class                                        | Findings | Files | Proposed disposition                                |
| -------------------------------------------- | -------: | ----: | --------------------------------------------------- |
| A. False positive: kind label or value       |       16 |    14 | Allowlist entries (A1–A10)                          |
| B. False positive: denial or diagnostic list |        5 |     2 | Allowlist entries (B1–B2), the row 32 precedent     |
| C. False positive: local non-SSH executable  |        1 |     1 | Allowlist entry (C1)                                |
| D. Test support, no real SSH launch          |        9 |     4 | Reviewer decision R1 (checker scope or allowlist)   |
| E. Test support that launches or shims SSH   |       14 |     5 | Reviewer decision R1 plus R2 (U9 `ssh-keygen` rule) |
| **Total**                                    |   **45** |    26 |                                                     |

## A. False positives: kind labels and values (rule 1)

In every case below, `"ssh"` (or `"SSH"`) is a discriminant, label, path segment or attribute value. None of them is a `spawn`/`execFile` file argument or a shell command word. Rule 1's spawn-window heuristic matches them because a spawn-like identifier sits on a nearby line.

| ID  | File (SHA-256 prefix)                                                                                                                                    | Line(s)              | What the literal is                                                                                |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | -------------------------------------------------------------------------------------------------- |
| A1  | `remote-agent/remoteAgentOwnedPty.launch.ts` (`700d52798f37`)                                                                                            | 35                   | `ShellHostScope.kind` comparison                                                                   |
| A2  | `ssh/sshConfigSources.ts` (`05b2bc19e7e2`)                                                                                                               | 21                   | Path segment `C:\ProgramData\ssh` for the system config directory                                  |
| A3  | `provider/subProviderDisplayNames.ts` (`e323ddb61171`)                                                                                                   | 86                   | Uppercase acronym `"SSH"` in a display-name casing list                                            |
| A4  | `terminal/Layers/DirectShellLaunch.owner.ts` (`5b6ac949e9c0`)                                                                                            | 56                   | `host.kind === "ssh"`                                                                              |
| A5  | `terminal/Layers/ShellProfiles.remote.identity.ts` (`14340b51e8cf`)                                                                                      | 80, 81               | `kind: "ssh"` and a host-id hash component                                                         |
| A6  | `terminal/Layers/ShellProfiles.remote.protocol.ts` (`9161e8aac4dd`)                                                                                      | 88                   | `host.kind !== "ssh"`                                                                              |
| A7  | `terminal/Layers/ShellProfiles.sshOwner.ts` (`54b472e4fa4e`)                                                                                             | 44                   | `kind: "ssh"` for an owner-listed shell host                                                       |
| A8  | `workspace/Layers/WorkspaceFileSystem.ts` (`5a255082a998`), `.range.ts` (`dd8f954f3ba2`), `.search.ts` (`91bcf2fbe4d6`), `.write.ts` (`79e22a2ec314`)    | 90, 180; 90; 154; 95 | `toolTarget.transport === "ssh"`, which routes to the owner port                                   |
| A9  | `ws/wsRpcHandlers.sshConnectionState.ts` (`9ff9d3b933cb`)                                                                                                | 32                   | Span attribute `{ "rpc.aggregate": "ssh" }` (connection-states lane, new)                          |
| A10 | `terminal/Layers/Manager.shell.direct.hosted.test.helpers.ts` (`952a88b4e83c`), `remote-agent/remoteAgentOwnedPty.profile.testUtils.ts` (`0264f02a6c7c`) | 12; 35               | Test helper values: `terminalId: "ssh"` and a fixture profile `shell: "ssh"` that is never spawned |

**Proposed entries.** Use one entry per file, scoped to `rule: 1, symbol: "ssh"` (A3 uses `symbol: "SSH"`). Each needs a reason such as "Kind discriminant/label, not a launch argument; the launch goes through the owner port", plus a reference to cutover design §a and this report. A8 should be four entries, one per file.

**Alternative for the reviewer (A1–A9).** A checker change could stop rule 1 from treating a literal in a `===`/`!==` comparison, an object `kind:` property or a `path.join` argument as a command position. That would remove these without allowlist growth, but it is a heuristic change to an S4 gate and needs its own review.

## B. False positives: denial and diagnostic lists (rule 2)

| ID  | File (SHA-256 prefix)                                           | Line(s)    | What it is                                                                                                                                     |
| --- | --------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | `git/Layers/GitCore.initiatingTransport.ts` (`fe5a5bd60d40`)    | 55, 56     | `AMBIENT_TRANSPORT_ENV`, read only by `ambientTransportEnvironment()` to **refuse** a caller environment that sets `GIT_SSH`/`GIT_SSH_COMMAND` |
| B2  | `ssh/sshOwnerPickerProof.startupDiagnostic.ts` (`79b58ee16f67`) | 49, 50, 65 | Remedy map keyed by OpenSSH directive name (`ControlMaster`, `ControlPersist`, `ControlPath`), used to explain a refused config directive      |

**Proposed entries.** For B1, `rule: 2` entries for `GIT_SSH` and `GIT_SSH_COMMAND` with the same reasoning as keep row 32 (`remoteAgentGit.ts`): an environment denial list, not a transport launch. For B2, three `rule: 2` entries (`ControlMaster`, `ControlPersist`, `ControlPath`): a diagnostic text table for refused directives that never reaches an argv or config writer.

## C. False positive: local non-SSH executable (rule 4)

| ID  | File (SHA-256 prefix)                                                | Line | What it is                                                                                                                                                                                                                                    |
| --- | -------------------------------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | `provider/Layers/OpencodeV2/ServerManager.child.ts` (`0465c2ab02d7`) | 121  | `executableVersion(config, env, executable, prefix)` runs the **local** OpenCode v2 binary's `--version` with `shell: false`. The remote v2 path goes through `startOwnedV2SshProcess` (owner), and this function never sees a remote target. |

**Proposed entry.** `rule: 4, symbol: "executableVersion"`, with the reason "Local OpenCode v2 child version probe; the remote v2 lane is owner-selected (`ServerManager.sshOwner.ts`)". Before signing, the reviewer should confirm that `executable` is always the resolved local binary and never an `ssh` wrapper.

## D. Test support with no real SSH launch

These are non-`*.test.*` support files, so the checker's test filter does not skip them. Only test files import them (each was checked with `rg` against non-test importers).

| ID  | File (SHA-256 prefix)                                                                   | Rule / line | What it is                                                                                                               |
| --- | --------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------ |
| D1  | `codex/codexAppServerManager.pendingStart.fixtures.ts` (`b3653ed7ac62`)                 | 1 / 62, 72  | Writes a **fake** `ssh` shell script into a temp dir (filename, not a launch)                                            |
| D2  | `git/Layers/GitCore.ssh.owner.testInputs.ts` (`74089eb0c170`)                           | 2 / 70      | Refusal test input `env: { GIT_SSH_COMMAND: "other" }`                                                                   |
| D3  | `provider/Layers/OpencodeV2/SharedService.native.isolation.fixture.ts` (`3d117e68647d`) | 4 / 83      | Approved native-fixture OpenCode `--version`. Note: despite the name, product `ServerManager.child.ts` imports this file |
| D4  | `ssh/sshOwnerPickerProof.backendRestart.preload.ts` (`9445619d12fc`)                    | 1 / 18      | Test preload that **refuses** SSH-family spawns (`throw "Refusing SSH outside the selected disposable native owner"`)    |

D3 is the exception to "only tests import it". `SharedService.native.isolation.fixture.ts` is imported by product `ServerManager.child.ts`, `NativeCompatibility.qualification.assemble.ts` and `SharedService.native.isolation.approvals.ts`. The finding itself is a local OpenCode launch, not SSH, but the reviewer should decide whether a product-imported module may keep the `.fixture.ts` name (see R3).

## E. Test support that launches or shims SSH

| ID  | File (SHA-256 prefix)                                                    | Rule / lines               | What it is                                                                                                                                 |
| --- | ------------------------------------------------------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| E1  | `server.sshOwnerBaseline.fixture.ts` (`a6944a19140c`)                    | 1 / 14 (×5 symbols), 37    | Installs sandboxed **recorder** shims for `ssh`, `ssh-keygen`, `ssh-keyscan`, `ssh-add`, `ssh-agent` that log and `exit 91`                |
| E2  | `remote-agent/remoteAgentControl.owner.live.fixture.ts` (`5e8458f7eee5`) | 1 / 116                    | `execFileSync("ssh", …)` harness shell for the live external-VM tests (connection-states lane file, uncommitted)                           |
| E3  | `ssh/sshOwnerPickerProof.fixture.ts` (`1b2107dcee3c`)                    | 2 / 88                     | Loopback fixture master `ssh -M -N` with `ControlPersist=no`                                                                               |
| E4  | `ssh/sshPicker.loopback.fixture.ts` (`68d100864c67`)                     | 1 / 294, 295; 2 / 282, 283 | Writes sandboxed `ssh` and `ssh-keygen` wrappers for the loopback `sshd` fixture; client config sets `ControlMaster no`/`ControlPath none` |
| E5  | `ssh/sshPicker.loopback.fixture.linux.sandbox.ts` (`d9f46e7b60fc`)       | 2 / 265, 266               | Linux sandbox probe: an outside `ControlMaster=yes` socket that the test proves the owner cannot reach                                     |

## R1 decision and results (27 November 2026)

**Decision (user, approved).** The checker skips dot-notation test-support files, except those that product code imports. This is R1 option 1, with the R3 safety concern handled by an import check instead of a rename.

**What changed in the checker** ([`testSupport.ts`](../../protocol/ssh-owner/release-evidence/structural/testSupport.ts), [README](../../protocol/ssh-owner/release-evidence/structural/README.md#test-support-exclusion-r1-27-november-2026)):

- A script file is test support when its basename has, after the first dot segment, a `fixture`, `fixtures`, `testUtils`, `testInputs` or `preload` segment, or a `test.helpers` pair. Dot sub-modules such as `sshPicker.loopback.fixture.linux.sandbox.ts` count. `*.test.*`, `*.spec.*` and `*.browser.*` were already skipped and are unchanged.
- A test-support file stays scanned when a non-test file imports it, directly or through other test-support files. Relative `import`, `export … from`, `import()` and `require()` specifiers are resolved, type-only imports included.
- The exclusion applies only with `--import-context <path>`; without it nothing is skipped (fail closed). Skipped files are listed with their SHA-256 in `testSupportSkipped`.
- **U9.** This is a classification, not an allowlist entry. It matches no rule, symbol or path list, no allowlist entry was added, and the parser still rejects any `ssh-keygen` entry.
- **Tests.** `testSupport.test.ts` covers an excluded test-support file (including an `ssh-keygen` shim), a test-support file imported by product code (still scanned), a product file (still scanned), transitive imports through support files, and no skip without an import context.

**Run.** Same per-directory loop as above, with `--import-context apps/server/src` added for the after run. The before run is the same tree without the flag, which matches the old checker's behaviour.

| Run    | Files scanned | Findings | Allowlisted | Unallowlisted | Test-support skipped |
| ------ | ------------: | -------: | ----------: | ------------: | -------------------: |
| Before |         6,495 |       64 |          19 |        **45** |                    0 |
| After  |         6,261 |       45 |          19 |        **26** |                  234 |

The 19 findings removed: D1 (2), D2 (1), D4 (5, one per SSH-family name on line 18), E1 (6), E2 (1), E5 (2) and the two A10 test-helper values. The 26 that remain are A1–A9 (14), B1–B2 (5), C1 (1), D3 (1), E3 (1) and E4 (4). That is 3 more than the expected 23, because of R5 below.

- **D3 stays scanned**, as intended: `NativeCompatibility.qualification.assemble.ts` (product) imports `SharedService.native.isolation.fixture.ts`.
- **E3 and E4 stayed scanned** because `ssh/sshOwnerPickerProof.integration.ts`, which had a product-style name, imports `sshOwnerPickerProof.fixture.ts` and (type-only) `sshPicker.loopback.fixture.ts`. R5 renamed it; see [R5 result](#r5-result-27-november-2026).

## R5 result (27 November 2026)

**Change.** `ssh/sshOwnerPickerProof.integration.ts` was renamed (plain `mv`, nothing staged) to `ssh/sshOwnerPickerProof.integration.testUtils.ts`, and every import was updated: 61 files, all `*.test.ts` except `ssh/sshOwnerPickerProof.scopedNative.fixture.ts` and `provider/Layers/OpencodeV2/ServerManager.sshOwner.native.fixture.ts`. No non-test, non-support file imports it, and the checker agrees: it is now in `testSupportSkipped`. No allowlist entry was added and the checker was not changed.

**Run.** The same per-directory loop with `--import-context apps/server/src`, before and after the rename on the same tree:

| Run         | Files scanned | Findings | Allowlisted | Unallowlisted | Test-support skipped |
| ----------- | ------------: | -------: | ----------: | ------------: | -------------------: |
| Before (R1) |         6,263 |       45 |          19 |        **26** |                  234 |
| After (R5)  |         6,258 |       40 |          19 |        **21** |                  239 |

The tree gained 2 files since the R1 run (6,261 → 6,263 scanned), with no change in findings. The rename removed all 5 E3 and E4 findings (`sshOwnerPickerProof.fixture.ts:88` and `sshPicker.loopback.fixture.ts:282, 283, 294, 295`), That is 2 below the 23 expected earlier: the 23 came from R1 option 1 clearing D1, D2, D4 and E1–E5 (22 of 45) and did not count the two A10 test-helper values that the R1 exclusion also skips. The 5 newly skipped files are `sshOwnerPickerProof.integration.testUtils.ts`, `sshOwnerPickerProof.fixture.ts`, `sshPicker.loopback.fixture.ts`, `sshPicker.loopback.fixture.authGate.ts` and `sshPicker.loopback.fixture.interactive.ts`. The 21 that remain are A1–A9 (14), B1–B2 (5), C1 (1) and D3 (1); none is test support except D3, which product code imports.

## Reviewer decisions needed

- **R1. Test-support scope. Decided 27 November 2026: option 1 with an import check** (see [R1 decision and results](#r1-decision-and-results-27-november-2026)). The original options are kept below for the record.
- **R1 (original text). Test-support scope.** The checker skips `*.test.*`, `*.spec.*`, `*.browser.*` and `fixture(s)/` directories, but not the repository's dot-notation support files: `*.fixture.ts`, `*.fixtures.ts`, `*.testUtils.ts`, `*.test.helpers.ts`, `*.testInputs.ts` and `*.preload.ts`. There are three options:
  1. **Extend `TEST_FILE` in `rules.ts`** to those suffixes. This clears D1, D2, D4 and E1–E5 (22 findings) with no allowlist growth. The catch is that it would also skip D3, a product-imported `.fixture.ts`, so it should come with R3.
  2. **Add per-file allowlist entries** for D and E. This is blocked for the `ssh-keygen` findings by R2.
  3. **Move the files** under a `fixtures/` directory. This is a large rename across files that other lanes are editing.

  Recommendation: option 1 plus R3, decided by the S4 reviewer, because it changes a gate.

- **R2. U9 and `ssh-keygen`.** `allowlist.ts` refuses any entry whose path or symbol names `ssh-keygen` (U9). E1 and E4 each have an `ssh-keygen` finding in test shims, so they cannot be allowlisted by symbol. A symbol-less rule 1 entry would cover them, but that sidesteps U9's intent. Only R1 option 1 or 3 resolves them cleanly. **After R1:** E1 is skipped. E4 (`sshPicker.loopback.fixture.ts:295`) stayed scanned because of R5. **After R5:** E4 is skipped too, so no scanned finding needs an `ssh-keygen` entry; U9 itself is unchanged.
- **R3. Product module named `.fixture.ts`.** `provider/Layers/OpencodeV2/SharedService.native.isolation.fixture.ts` is imported by product code. If R1 option 1 is chosen, rename it, for example to `SharedService.native.isolation.ts`, so the test-support filter never hides product code. That rename touches three importers and belongs to the OpenCode v2 owner. **After R1:** the import check keeps this file scanned, so the filter cannot hide it and the rename is no longer needed for safety. Whether to rename it for clarity stays open.
- **R4. E2 live harness.** `remoteAgentControl.owner.live.fixture.ts` is the only real `execFileSync("ssh")` in TypeScript under `apps/server/src`. It is test-only (imported by `*.linux.test.ts`), but it is a real TS SSH launch. Confirm that it is acceptable as non-product harness (the row 55 precedent) and not a cutover-inventory row. **After R1:** only tests import it, so it is now skipped and no longer counted. The question stays open.
- **R5. Test helper with a product-style name (new, 27 November 2026).** `ssh/sshOwnerPickerProof.integration.ts` imports `expect` from `vitest`, and only tests and `provider/Layers/OpencodeV2/ServerManager.sshOwner.native.fixture.ts` import it. Its name is not a test-support name, so the checker treats it as product code, and E3 and E4 (5 findings) stay scanned. Options: rename it to a test-support name (for example `sshOwnerPickerProof.integration.testUtils.ts`, which touches 61 importing files, most of them in the parallel SSH lanes), or allowlist E3 and E4's non-`ssh-keygen` findings and keep E4's `ssh-keygen` finding blocked under R2. The checker was not widened to guess from a `vitest` import. **Resolved 27 November 2026 by the rename** (see [R5 result](#r5-result-27-november-2026)): unallowlisted findings went from 26 to 21.

## Not in scope of this draft

- Indirect launches (Git/`gh` invoking `ssh`, `ProxyCommand`, `LocalCommand`, `Match exec`) belong to the cutover process-trace checker.
- `apps/desktop/src`, `apps/server/scripts` and the Rust crates were not re-scanned here.
