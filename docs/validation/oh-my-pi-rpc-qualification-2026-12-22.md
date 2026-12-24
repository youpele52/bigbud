# oh-my-pi Phase 0: local transport qualification, 2026-12-22

**Selected `omp --mode rpc-ui`.** The [plan](/Users/youpele/DevWorld/bigbud/docs/plans/2026-12-22-oh-my-pi-provider-plan.md) now supports stable 19.8.9 with a trusted-project warning. The original qualification used a disposable project; see the installed build follow-up below.

## Setup and reproducibility

- macOS arm64, checkout base `947bdcfa881`. The existing PATH command reported `omp/15.6.0` and was left untouched. npm `latest` returned `19.8.9`. Used the [tagged release](https://github.com/can1357/oh-my-pi/releases/tag/v19.8.9) `omp-darwin-arm64` in a new temporary directory; SHA-256 `7b297508471e12078e72c4abd7acf020f106075f8f2d3b28504a3d95a6211678` matched GitHub release metadata, and `--version` returned `omp/19.8.9`. No global installation or update.
- Empty trusted project, disposable HOME and TMPDIR, no inherited account or provider environment. macOS `sandbox-exec` denied networking except a scripted HTTP fixture on loopback. `models.yml` supplied a single `fixture/fixture` OpenAI completions endpoint with a dummy key. No model or account used. The fixture returned deterministic SSE text or tool calls based on the last user marker, then text after tool results. For cancellation it withheld output for 20 seconds. No credentials, real transcripts or local session paths are included here.
- RPC: `--mode rpc-ui --model fixture/fixture --approval-mode always-ask --no-extensions`; negotiate 2, read state, subscribe at `progress`, register `echo_host`. ACP: `omp acp` with `modelRoles.default: fixture/fixture` and `tools.approvalMode: always-ask` in the disposable config. Used the repository `effect-acp/client` with protocol 1, fs/terminal disabled, form support, permission cancellation and a registered `elicitation/create` extension handler. The first attempt without that handler returned method not found.
- Separately exercised [the implemented transport](/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/OhMyPi/RpcProcess.ts) and version helper through a temporary executable path containing a space with **all** networking denied. Both explicit `--mode rpc --no-ui --no-tools` and default `rpc-ui` passed startup and returned `get_state` with the fixture model and `isSettled: true`, then exited on close. The longer RPC sequence below used a direct JSONL harness, not the full adapter.

- A second transport smoke used the loopback fixture to stream 140,000 indexed UTF-8 tokens (six digits followed by `é`), then drained `get_messages_page` through every `nextCursor`. The 1,120,000-byte assistant text matched exactly, exceeding the physical frame limit. A single page returned only the user prompt. An earlier all-identical token fixture triggered OMP repetition recovery and was unsuitable for this assertion.

## Observations

Times are elapsed seconds in one warm run, not performance guarantees. The first cold RPC trial reached ready/state at 2.487/2.688 s. Timings after restart use a fresh clock for RPC; ACP uses one continuous clock.

| Step                 | RPC UI                                                                                                                                                 | ACP                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Startup and send     | `ready` 0.850, negotiated 1.049, state 1.092, first completed result 1.319.                                                                            | Initialize 0.199, session created 0.471, first `end_turn` 0.511.                                                         |
| Mutating tool denied | `write` to `sample.txt` requested `select` with `approval:true` and `toolCallId`; cancellation returned tool denial.                                   | `session/request_permission` cancelled; tool reported permission cancelled. Project stayed empty.                        |
| Question             | `ask` returned a `form` containing HTML. Cancelled without rendering; result `aborted` 1.405. No safe general HTML renderer established.               | `elicitation/create` delivered structured form property `name`; cancellation ended prompt at 0.628.                      |
| Host and delegation  | Approved the isolated echo tool once; correlated result reached the fixture. Denied parent `task`: tool reported denial and no workers started.        | No equivalent host replacement, worker subscription, targeted stop or explicit settled signal established in tagged ACP. |
| Interrupt            | `abort` during withheld output: `prompt_result` aborted and settled at 1.880.                                                                          | `session/cancel` after 500 ms: prompt `cancelled` at 1.133.                                                              |
| Kill, reopen, send   | SIGKILL after interrupt, fresh process, exact `switch_session` by saved file. Same session ID, file and model. Next prompt completed settled at 0.700. | SIGKILL after interrupt, fresh initialize, `session/load` by ID, next `end_turn` at 1.652.                               |

A second paired run used the actual `edit` tool against an existing one-line `sample.txt` (`@@:open`, `@@:find original`, `@@:rep changed`). RPC surfaced `Allow tool: edit` and reported tool denial. ACP reported permission cancelled. The file still contained `original`, both next sends succeeded and the RPC worker and history checks reproduced.

**Recovery caveat:** `get_messages_page` reported 20 live messages versus 18 restored. Two empty `assistant` entries with `stopReason: aborted` disappeared. Ordered roles and contents matched exactly after excluding those two placeholders. Do not assume message count equality or treat a missing transcript as a new session. This does not establish recovery during an ambiguous in-flight send.

## Sanitized RPC observations

Selected fields only; IDs shortened and grouped by operation. `ready` advertised v1/v2, 1,048,576 physical bytes and 67,108,864 reassembled bytes. A startup `setWidget` arrived before negotiation completed. Prompt admission and yield were separate frames.

```jsonl
{"type":"response","command":"prompt","id":"p","success":true}
{"type":"extension_ui_request","method":"select","approval":true,"toolCallId":"write"}
{"type":"extension_ui_request","method":"form","html":"[omitted]"}
{"type":"host_tool_call","id":"h","toolName":"echo_host","arguments":{"message":"fixture"}}
{"type":"host_tool_result","id":"h","result":{"content":[{"type":"text","text":"fixture-host-ok"}]}}
{"type":"prompt_result","id":"task","status":"completed","sessionSettled":false}
{"type":"subagent_lifecycle","payload":{"id":"worker0","parentToolCallId":"batch","detached":true,"status":"started"}}
{"type":"subagent_lifecycle","payload":{"id":"worker1","parentToolCallId":"batch","detached":true,"status":"started"}}
{"type":"cancel_subagent","subagentId":"worker0"}
{"type":"response","command":"cancel_subagent","success":true,"data":{"cancelled":true}}
{"type":"subagent_lifecycle","payload":{"id":"worker0","status":"aborted"}}
```

After reopening, approved one parent `task` with two named assignments withholding output. Observed both lifecycle starts, progress frames and a completed but **unsettled** parent. At 1.749 s `cancel_subagent` acknowledged worker0; by 2.151 s an aborted terminal frame was read and `get_subagents` listed only worker1. Cancelled worker1 separately and observed its own aborted frame at 2.570 s. These include client polling delays. This qualifies native targeting, not shared card persistence, thread Stop, final settlement after worker cancellation, or inherited worker restrictions.

## Additional local adapter run

The coordinator separately ran the [session implementation](/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/OhMyPi/Adapter.lifecycle.ts) against the sandboxed standalone 19.8.9 binary and scripted local endpoint, using a disposable workspace and session store. This exercised the internal session path, not a production launch, real account or end-to-end UI. The release guard remained in place.

- The discovery command set returned the configured fixture model and built-in commands. The session registered bigbud host tools, returned fixture text, closed, reopened the saved transcript and completed another prompt.
- The first worker run reached a parent approval and stalled because the harness had no responder. After terminating that fixture and adding a scoped one-shot task answer, the repeated run emitted `request.opened`, `request.resolved` and two `task.updated` starts. The first targeted Stop emitted stopped for one ID while the other continued progressing. The second Stop emitted stopped for the remaining ID. The harness closed the parent while it was still active; this checks individual Stop, not natural final settlement or thread-wide Stop.
- A separate run repeated resume, switched to Plan, returned to Chat and completed `/compact`. No live paid provider, customer data or repository contents were used as model input.

## Installed build follow-up

After the Mac installation changed to 19.8.9, the strict greater-than check prevented model discovery and session startup. With the inclusive minimum, the normal discovery path reported 238 models and five commands with the Git warning. A separate run used the installed executable through the production adapter with a disposable profile, trusted empty project and networking denied. It reached `ready` and stopped cleanly. The credential-free probe without a configured model had previously exited before discovery. No paid prompt was sent. The warning is advisory, not a sandbox.

## Form, background and SSH follow-up

- An isolated 19.8.9 run against the scripted loopback model emitted an HTML `ask` form. The [inert translator](/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/OhMyPi/Adapter.forms.ts) produced a shared `user-input.requested` event. A scripted text answer returned through `extension_ui_response.data`; `user-input.resolved` and a completed turn followed. No markup ran in a browser. This was an adapter run, not a human UI test.
- Text fields, numeric bounds, labels, radio and checkbox groups, single and multi-selects use shared typed answers. Unknown/active elements, hidden controls, file uploads, secrets, protected requests and oversized forms cancel instead of partially submitting. The adapter does not evaluate arbitrary validation patterns or send the form to a URL.
- A separate isolated, no-tools review invoked the same local simulator and returned exactly the scripted response. Automated cases cover rejected model substitution, dispatch fencing, unsupported targets, disabled configuration and oversized review responses. No live paid generation or learning on user data was attempted.

## Milestone B/C validation — 22 December 2026

- **Remote execution.** SSH owner lease kind 3 is now launch-capable. [Socket integration tests](/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/OhMyPi/Remote.test.ts) exercise negotiation, pending-request cancellation and rebind after owner replacement. [Adapter tests](/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/OhMyPi/Adapter.integration.test.ts) verify target-bound cursors, refusal of mixed targets, private sandbox refusal, missing-owner errors and no local fallback. Protocol golden vectors, owner admission tests, web picker and contract tests passed.
- **Linux launch smoke.** Verified SHA-256 `40f99ec25878ccbec94a0239f936a0150e2c608f3f57f81775a6554304769748` against GitHub release metadata for `omp-linux-arm64` 19.8.9. Ran the assembled Rust owner launch script with the real executable in an offline Debian bookworm-slim ARM64 container, no checkout mounted. The version probe, target-owned transcript directory, RPC v2 negotiation, settled state, `events` subscription and clean exit on stdin closure passed. This was the target launch script, not a real SSH connection or packaged Linux desktop.
- **macOS bundle.** Built the production server with an extra adapter entry in a temporary output directory. The bundler reported an unresolved Bun-only SQLite module in the Cursor path. Electron 40.6.0 in Node mode opened the bundled adapter with a disposable sandboxed OMP profile, reached ready and closed. This is not a signed installer or full UI qualification.
- **MCP.** A disposable offline project and config using the tagged real binary completed list → approved disable → list showing disabled → approved enable. The [command mapping](/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/OhMyPi/Adapter.commands.ts) drops connection locations and distinguishes configuration from live health. Tests cover denial, stale responses, invalid names and reserved bridge protection. Native reconnect is TUI-only; reload does not prove that the live tool set changed.
- **Metadata.** A network-denied run with a synthetic environment key verified the real `openai-responses` model descriptor and standard endpoint without dispatching a prompt. Synthetic admission tests cover key rotation, PATH changes, invalid target, endpoint and version drift. No real credentials were sent and no paid generation was exercised.
- **Limits.** Exact transcript-plus-files rewind and direct extra-root isolation are explicitly unsupported; neither a native tree operation nor an approval prompt proves restoration or isolation. The existing generic fork is available. The upstream Git warning is unchanged; the latest stable and installed versions were still 19.8.9 at this check.

## Additional plan-to-code review

- **Plan approvals:** [Artifact checks](/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/OhMyPi/Adapter.planArtifact.ts) restrict the native approval dialog to a session-local, nonempty, singly linked plan. The adapter checks the file identity again before sending approval. Missing, changed, redirected or unverifiable artifacts cancel. Remote plan approval is unavailable until identity can be checked on the execution host. These checks do not make OMP’s subsequent file read atomic. The first scripted run tried a nonexistent standalone `propose` tool. Repeating with OMP’s native `propose fixture` via its Bash tool reached the question panel event path, returned `Refine plan` and completed the turn. No real project plan was executed.
- **Shutdown:** the adapter now waits for process closure and remote lease teardown before releasing a thread. The actual 19.8.9 simulator run resumed the exact transcript immediately after close, with no delay, then ran and stopped two native workers. A separate regression verifies that Stop invalidates the outstanding local MCP approval before another turn can answer it.
- **Host tools:** OMP accepted the updated [host tool registry](/Users/youpele/DevWorld/bigbud/apps/server/src/orchestration-tools/OhMyPiOrchestrationBridge.tools.ts). Browser and computer use are registered as `bigbud_browser` and `bigbud_computer_use` to avoid native tool conflicts. Shared resource, remote-agent and peer tools use the existing server-authorized routes. Registration and simulated routing are not evidence of live desktop control or installation on another machine.

## Remaining gates

Restrict use to trusted projects pending a verified upstream fix. No terminal authentication, live account, arbitrary question submission, policy matrix, complete packaged-platform verification, update execution, or end-to-end shared subagent UI was attempted. Repeat the fixture on the fixed release. Automated framing and subprocess checks are in [RpcProcess.test.ts](/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/OhMyPi/RpcProcess.test.ts) and [Cli.test.ts](/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/OhMyPi/Cli.test.ts).
