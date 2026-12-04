/** Synthetic-only event candidates; none of these fixtures qualifies a live provider adapter. */
export type TerminalHookQualificationProvider = "codex" | "copilot" | "opencode";

export interface TerminalHookQualificationFixture {
  readonly id: string;
  readonly provider: TerminalHookQualificationProvider;
  readonly candidate: string;
  readonly payload?: Readonly<Record<string, unknown>>;
  readonly expectedObservation: string;
  readonly mustNotInfer: ReadonlyArray<string>;
  readonly evidence: "synthetic-only";
}

const syntheticEvidence = "synthetic-only" as const;
const noQualification = [
  "provider dispatch or installed-version payload compatibility",
  "native trust acceptance or production adapter eligibility",
] as const;

/**
 * Use these records to exercise local capture/interpretation code without invoking a CLI.
 * Codex/Copilot payload fragments include only documented candidate event names and IDs;
 * they are not asserted to be complete native stdin examples.
 */
export const terminalHookQualificationFixtures: ReadonlyArray<TerminalHookQualificationFixture> = [
  {
    id: "codex-startup",
    provider: "codex",
    candidate: "SessionStart",
    payload: { session_id: "synthetic-codex-session" },
    expectedObservation: "candidate session binding event",
    mustNotInfer: [
      ...noQualification,
      "fresh versus resumed lifecycle unless documented event data says so",
    ],
    evidence: syntheticEvidence,
  },
  {
    id: "codex-prompt",
    provider: "codex",
    candidate: "UserPromptSubmit",
    payload: { session_id: "synthetic-codex-session", turn_id: "synthetic-codex-turn" },
    expectedObservation: "candidate turn work event scoped to the documented session and turn IDs",
    mustNotInfer: noQualification,
    evidence: syntheticEvidence,
  },
  {
    id: "codex-stop",
    provider: "codex",
    candidate: "Stop",
    payload: { session_id: "synthetic-codex-session", turn_id: "synthetic-codex-turn" },
    expectedObservation:
      "candidate turn boundary; validate its documented passive reply separately",
    mustNotInfer: [...noQualification, "that a permission prompt was shown or resolved"],
    evidence: syntheticEvidence,
  },
  {
    id: "codex-permission-request",
    provider: "codex",
    candidate: "PermissionRequest",
    payload: { session_id: "synthetic-codex-session" },
    expectedObservation: "candidate permission request only",
    mustNotInfer: [...noQualification, "that an approval prompt became visible or was approved"],
    evidence: syntheticEvidence,
  },
  {
    id: "codex-interrupt",
    provider: "codex",
    candidate: "Interrupt",
    payload: { session_id: "synthetic-codex-session" },
    expectedObservation: "candidate interruption boundary",
    mustNotInfer: noQualification,
    evidence: syntheticEvidence,
  },
  {
    id: "codex-session-end",
    provider: "codex",
    candidate: "SessionEnd",
    payload: { session_id: "synthetic-codex-session" },
    expectedObservation: "candidate session teardown boundary",
    mustNotInfer: noQualification,
    evidence: syntheticEvidence,
  },
  {
    id: "copilot-camel-case-start",
    provider: "copilot",
    candidate: "sessionStart",
    payload: { sessionId: "synthetic-copilot-session" },
    expectedObservation: "candidate camelCase session-start observation; do not interpret as work",
    mustNotInfer: [...noQualification, "a resumed-session work event"],
    evidence: syntheticEvidence,
  },
  {
    id: "copilot-camel-case-prompt",
    provider: "copilot",
    candidate: "userPromptSubmitted",
    payload: { sessionId: "synthetic-copilot-session" },
    expectedObservation: "candidate camelCase submitted-prompt event",
    mustNotInfer: noQualification,
    evidence: syntheticEvidence,
  },
  {
    id: "copilot-pascal-alias",
    provider: "copilot",
    candidate: "UserPromptSubmitted",
    payload: { session_id: "synthetic-copilot-session" },
    expectedObservation:
      "candidate PascalCase alias using the documented snake_case payload dialect",
    mustNotInfer: noQualification,
    evidence: syntheticEvidence,
  },
  {
    id: "copilot-permission-request",
    provider: "copilot",
    candidate: "permissionRequest",
    payload: { sessionId: "synthetic-copilot-session" },
    expectedObservation:
      "candidate permission request; visibility and resolution need live qualification",
    mustNotInfer: [...noQualification, "that an approval prompt became visible or was resolved"],
    evidence: syntheticEvidence,
  },
  {
    id: "copilot-notification",
    provider: "copilot",
    candidate: "notification",
    payload: { sessionId: "synthetic-copilot-session" },
    expectedObservation:
      "candidate notification only; do not infer approval without event semantics",
    mustNotInfer: [...noQualification, "that an approval prompt became visible or was resolved"],
    evidence: syntheticEvidence,
  },
  {
    id: "copilot-agent-stop",
    provider: "copilot",
    candidate: "agentStop",
    payload: { sessionId: "synthetic-copilot-session" },
    expectedObservation: "candidate agent turn boundary",
    mustNotInfer: noQualification,
    evidence: syntheticEvidence,
  },
  {
    id: "copilot-error",
    provider: "copilot",
    candidate: "errorOccurred",
    payload: { sessionId: "synthetic-copilot-session" },
    expectedObservation: "candidate error event",
    mustNotInfer: noQualification,
    evidence: syntheticEvidence,
  },
  {
    id: "copilot-session-end",
    provider: "copilot",
    candidate: "sessionEnd",
    payload: { sessionId: "synthetic-copilot-session" },
    expectedObservation: "candidate session teardown boundary",
    mustNotInfer: noQualification,
    evidence: syntheticEvidence,
  },
  {
    id: "opencode-selected-root-binding",
    provider: "opencode",
    candidate: "plugin/SDK selected-root binding",
    expectedObservation:
      "synthetic scenario: bind only after proving the selected TUI root, not cwd or event order",
    mustNotInfer: [
      ...noQualification,
      "which root is selected from working directory or first event",
    ],
    evidence: syntheticEvidence,
  },
  {
    id: "opencode-execution-and-permission",
    provider: "opencode",
    candidate: "documented execution success/failure and permission event categories",
    expectedObservation: "synthetic scenario: keep success, failure, and permission facts separate",
    mustNotInfer: [
      ...noQualification,
      "idle means completion",
      "plugin events use command-hook stdout reply rules",
    ],
    evidence: syntheticEvidence,
  },
  {
    id: "opencode-volatile-stream-snapshot",
    provider: "opencode",
    candidate: "volatile event stream plus fresh state snapshot",
    expectedObservation:
      "synthetic scenario: reconcile stream observations against a fresh snapshot",
    mustNotInfer: [
      ...noQualification,
      "an event-only stream is authoritative across gaps or reconnects",
    ],
    evidence: syntheticEvidence,
  },
];
