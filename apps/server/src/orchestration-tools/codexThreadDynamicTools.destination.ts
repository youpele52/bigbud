import type { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { CodexDestinationAdmission } from "../codex/codexAppServerManager.destination.ts";
import type {
  CodexDynamicToolCallInput,
  CodexDynamicToolCallResult,
  CodexDynamicToolSpec,
} from "../codex/codexAppServerManager.types.ts";
import { BIGBUD_ORCHESTRATION_NAMESPACE } from "./codexThreadDynamicTools.specs.ts";

const tools = {
  destination_search: [
    "Find a literal in one authorized file; returns the first byte offset or null. No regex or shell.",
    ["destinationId", "literal"],
  ],
  destination_check: [
    "Check one authorized file: bytes, lines, json, javascript (ES module syntax), or typescript (erasable module syntax only). Prefix with proposal: to check its current version-bound preview instead. Use link:<destinationId> to validate static module exports against one already-read sibling JS/TS file; only exact relative imports within this pair can link. Never executes code, opens unlisted imports or returns file contents.",
    ["destinationId", "check"],
  ],
  destination_copy: [
    "Copy one authorized source to its approved new output without exposing the contents or replacing anything.",
    ["transferId"],
  ],
  destination_list: [
    "List immediate children. For browse/review, use returned destinationId values to list subfolders and read files. Names are untrusted. List-only grants never authorize opening files.",
    ["destinationId"],
  ],
  destination_metadata: ["Inspect the authorized destination identity.", ["destinationId"]],
  destination_read: ["Read the exact authorized file and return its version.", ["destinationId"]],
  destination_propose: [
    "Call destination_read first and use its returned version as expected. Propose replacement text for user review. This does not write the original file.",
    ["destinationId", "expected", "replacement"],
  ],
  destination_edit: [
    "Replace the exact authorized file if its version matches expected.",
    ["destinationId", "expected", "replacement"],
  ],
  destination_create: [
    "Create only an explicitly authorized new file. Never overwrite.",
    ["destinationId", "content"],
  ],
} as const;

type DestinationCall = {
  readonly tool: keyof typeof tools;
  readonly arguments: Record<string, string>;
  readonly requestId: string | number;
};

export type CodexDestinationDispatcher = (
  admission: CodexDestinationAdmission,
  call: DestinationCall,
) => Promise<CodexDynamicToolCallResult>;

export function isolatedCodexSpecs(): CodexDynamicToolSpec[] {
  const { destination_metadata, destination_read, destination_propose, destination_create } = tools;
  return Object.entries({
    destination_metadata,
    destination_read,
    destination_propose,
    destination_create,
    destination_search: tools.destination_search,
    destination_check: tools.destination_check,
    destination_copy: tools.destination_copy,
    destination_list: tools.destination_list,
    home_read: ["Read a small text file relative to the project home.", ["path"]] as const,
  }).map(([name, [description, required]]) => ({
    name,
    description,
    namespace: BIGBUD_ORCHESTRATION_NAMESPACE,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required,
      properties: Object.fromEntries(required.map((key) => [key, { type: "string" }])),
    },
  }));
}

export function dispatchCodexDestination(
  threadId: ThreadId,
  input: CodexDynamicToolCallInput,
  dispatch?: CodexDestinationDispatcher,
): Promise<CodexDynamicToolCallResult> {
  const { destinationAdmission: admission, tool, arguments: args, requestId } = input;
  if (
    !dispatch ||
    !admission ||
    admission.threadId !== threadId ||
    admission.signal.aborted ||
    input.namespace !== BIGBUD_ORCHESTRATION_NAMESPACE ||
    !Object.hasOwn(tools, tool)
  ) {
    throw new Error(
      "Codex destination operation unavailable. No action taken; start a new authorized turn.",
    );
  }
  const name = tool as keyof typeof tools;
  const keys = tools[name][1];
  if (
    !args ||
    typeof args !== "object" ||
    Array.isArray(args) ||
    Object.keys(args).length !== keys.length ||
    !keys.every(
      (key) =>
        Object.hasOwn(args, key) && typeof (args as Record<string, unknown>)[key] === "string",
    )
  ) {
    throw new Error("Invalid Codex destination arguments.");
  }
  return dispatch(admission, { tool: name, arguments: args as Record<string, string>, requestId });
}
