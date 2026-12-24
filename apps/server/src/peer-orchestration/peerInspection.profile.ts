import type {
  PeerReviewFinding,
  PeerReviewFocus,
  PeerInspectionRequest,
} from "@bigbud/contracts/server/remotePeer.inspection.ts";

export const profiles = {
  "error-handling": {
    label: "error handling",
    protocol: "scoped-error-review-v1",
    codes: ["empty-catch", "unhandled-rejection", "unchecked-response", "unhandled-parse"],
  },
  correctness: {
    label: "correctness",
    protocol: "scoped-correctness-v1",
    codes: ["boundary-condition", "stale-state", "missing-validation"],
  },
  "test-coverage": {
    label: "test coverage",
    protocol: "scoped-test-coverage-v1",
    codes: ["missing-assertion", "untested-failure", "untested-boundary"],
  },
} as const satisfies Record<
  PeerReviewFocus,
  {
    label: string;
    protocol: PeerInspectionRequest["protocol"];
    codes: readonly PeerReviewFinding[];
  }
>;
const focuses = Object.keys(profiles) as PeerReviewFocus[];
export const requestedFocus = (text: string) =>
  focuses.find((focus) => text.endsWith(` for ${profiles[focus].label}`));
export const protocolFocus = (protocol: PeerInspectionRequest["protocol"]) =>
  focuses.find((focus) => profiles[focus].protocol === protocol);
export function allowsFinding(
  protocol: PeerInspectionRequest["protocol"],
  finding: PeerReviewFinding,
) {
  const focus = protocolFocus(protocol);
  return (
    !!focus &&
    (finding === "needs-context" ||
      finding === "no-obvious-issue" ||
      profiles[focus].codes.some((code) => code === finding))
  );
}
