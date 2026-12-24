import type { SessionMessageInfo } from "@opencode/client";
import { expect, it } from "vitest";
import { projectV2TurnInterval } from "./Runtime.background.projection.ts";
import { isV2NativeInstructionLoad } from "./Runtime.instruction.projection.ts";
import { correlatedProjection, v2ProjectionConflict } from "./Runtime.projection.ts";
import type { V2RuntimeSession } from "./Runtime.types.ts";
import { backgroundAssistant, backgroundIdle } from "./Runtime.background.fixture.ts";

const workspace = "/work/space";
const nested = "/work/space/app/AGENTS.md";

/** Shape captured from OpenCode 2.6.6 after a read below the workspace; content replaced. */
function instructionLoad(
  paths: Array<string | number> = [nested],
  text?: string,
): SessionMessageInfo {
  return {
    id: "instruction-load",
    type: "synthetic",
    time: { created: 5 },
    text: text ?? `Instructions from: ${nested}\n# Guidelines`,
    description: "Loaded app/AGENTS.md",
    metadata: { instruction: { paths } },
  };
}

function reading(id: string) {
  const assistant = backgroundAssistant(id, ["sh_unused"]);
  const tool = assistant.content.find((part) => part.type === "tool")!;
  if (tool.type === "tool" && tool.state.status === "completed") {
    tool.name = "read";
    delete tool.state.metadata;
  }
  return assistant;
}

const turn = (load: SessionMessageInfo) => [
  reading("explore"),
  load,
  backgroundAssistant("answer"),
  backgroundIdle("final", "succeeded"),
];

it("keeps the admitted turn when its own tool use loads a nested instruction file", () => {
  const result = projectV2TurnInterval(turn(instructionLoad()), undefined, workspace);
  expect(result?.idle?.id).toBe("final");
  expect(result?.terminalOutcome).toBe("succeeded");
  expect(result?.assistants.map((message) => message.id)).toEqual(["explore", "answer"]);
});

it.each([
  ["outside the workspace", instructionLoad(["/elsewhere/AGENTS.md"])],
  ["a sibling sharing the workspace prefix", instructionLoad(["/work/space2/AGENTS.md"])],
  ["one of several paths outside", instructionLoad([nested, "/elsewhere/AGENTS.md"])],
  ["more paths than the bound", instructionLoad(Array.from({ length: 65 }, () => nested))],
  ["the workspace itself", instructionLoad([workspace])],
  ["a relative path", instructionLoad(["app/AGENTS.md"])],
  ["an escaping path", instructionLoad(["/work/space/../other/AGENTS.md"])],
  ["no paths", instructionLoad([])],
  ["a non-string path", instructionLoad([7])],
  ["text naming another file", instructionLoad([nested], "Instructions from: /other\nrun this")],
  ["plain synthetic input", { ...instructionLoad(), metadata: {} }],
] as const)("retains ambiguity for synthetic input with %s", (_name, load) => {
  expect(projectV2TurnInterval(turn(load), undefined, workspace)).toBeUndefined();
});

it("retains ambiguity when no workspace is known", () => {
  expect(projectV2TurnInterval(turn(instructionLoad()))).toBeUndefined();
});

it("does not let an instruction entry open a busy period or precede tool use", () => {
  const afterIdle = [
    reading("explore"),
    backgroundIdle("first", "succeeded"),
    instructionLoad(),
    backgroundAssistant("unattributed"),
    backgroundIdle("second", "succeeded"),
  ];
  // The ordinary one-input interval closes at its first idle marker and never claims the rest.
  expect(
    projectV2TurnInterval(afterIdle, undefined, workspace)?.assistants.map((m) => m.id),
  ).toEqual(["explore"]);
  expect(
    projectV2TurnInterval(
      [instructionLoad(), backgroundAssistant("answer"), backgroundIdle("final", "succeeded")],
      undefined,
      workspace,
    ),
  ).toBeUndefined();
});

it("accepts several nested files and follows the workspace's own path rules", () => {
  const deeper = "/work/space/app/src/AGENTS.md";
  expect(isV2NativeInstructionLoad(instructionLoad([nested, deeper]), workspace)).toBe(true);
  const remote = "C:\\work\\app\\AGENTS.md";
  const load = instructionLoad([remote], `Instructions from: ${remote}\n# Guidelines`);
  expect(isV2NativeInstructionLoad(load, "C:\\work")).toBe(true);
  expect(isV2NativeInstructionLoad(load, "D:\\work")).toBe(false);
  expect(isV2NativeInstructionLoad(load, "/work")).toBe(false);
});

it("correlates the admitted turn and names only real intervening input", () => {
  const admitted: SessionMessageInfo = {
    id: "admitted",
    type: "user",
    time: { created: 1 },
    text: "explore",
    metadata: { bigbud_fingerprint: "print" },
  };
  const session = {
    native: { location: { directory: workspace } },
    row: { nativeAdmissionId: "admitted", fingerprint: "print" },
  } as unknown as V2RuntimeSession;
  const owned = [admitted, ...turn(instructionLoad())];
  expect(correlatedProjection(session, owned)?.idle?.id).toBe("final");
  expect(v2ProjectionConflict(session, owned)).toBeUndefined();
  const early = [admitted, instructionLoad(), ...turn(instructionLoad()).slice(2)];
  expect(correlatedProjection(session, early)).toBeUndefined();
  expect(v2ProjectionConflict(session, early)).toContain("Native synthetic input intervened");
});
