import { OH_MY_PI_THINKING_LEVEL_OPTIONS } from "@bigbud/contracts/core/model";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  LOCAL_EXECUTION_TARGET_ID,
  TurnId,
  type ModelSelection,
  type ProviderSessionStartInput,
} from "@bigbud/contracts";
import { prepareRemoteOhMyPi } from "./Remote.ts";
import { isRecord } from "../Pi/Adapter.utils.ts";
import { resolveProviderSessionExecutionTargets } from "../../providerSessionExecutionTargets.ts";

export type Request = (command: { type: string; [key: string]: unknown }) => Promise<unknown>;

export function record(value: unknown) {
  if (!isRecord(value)) throw new Error("Invalid oh-my-pi RPC response.");
  return value;
}

function text(value: unknown) {
  if (typeof value !== "string" || !value.trim())
    throw new Error("Missing oh-my-pi session or model identity.");
  return value;
}

export function approvalMode(
  input: Pick<ProviderSessionStartInput, "runtimeMode" | "providerModeSelection">,
) {
  const fallback = {
    "approval-required": "always-ask",
    "auto-accept-edits": "write",
    "full-access": "yolo",
  }[input.runtimeMode];
  const selected = input.providerModeSelection?.permissions?.option ?? fallback;
  if (selected === "native" && input.runtimeMode === "full-access") return undefined;
  if (selected === "native") return fallback;
  if (selected !== fallback) throw new Error("Conflicting oh-my-pi access selection.");
  return selected;
}

export function remoteSessionTarget(input: ProviderSessionStartInput) {
  const targets = resolveProviderSessionExecutionTargets(input);
  if (targets.providerRuntimeExecutionTargetId !== targets.workspaceExecutionTargetId) {
    throw new Error("oh-my-pi requires the runtime and workspace on the same host.");
  }
  return targets.providerRuntimeExecutionTargetId === LOCAL_EXECUTION_TARGET_ID
    ? undefined
    : targets.providerRuntimeExecutionTargetId;
}

export async function prepareSession(
  input: ProviderSessionStartInput,
  stateDir: string,
  prepareRemote = prepareRemoteOhMyPi,
) {
  const targets = resolveProviderSessionExecutionTargets(input);
  const executionTargetId = remoteSessionTarget(input);
  if (input.sandboxMode !== undefined && input.sandboxMode !== "danger-full-access")
    throw new Error("oh-my-pi does not provide an isolated workspace.");
  const saved = input.resumeCursor === undefined ? undefined : record(input.resumeCursor);
  const access = approvalMode(input);
  if (saved && saved.executionTargetId !== executionTargetId)
    throw new Error("Mismatched oh-my-pi transcript host.");
  if (executionTargetId) {
    const cwd = text(input.cwd);
    if (saved) {
      if (saved.cwd !== cwd) throw new Error("Mismatched remote oh-my-pi transcript workspace.");
      text(saved.sessionId);
    }
    const { remote, directory } = await prepareRemote({
      executionTargetId,
      cwd,
      threadId: input.threadId,
      sessionEpoch: input.sessionEpoch ?? 0,
      access,
      sessionFile: saved ? text(saved.sessionFile) : undefined,
    });
    return { targets, cwd, args: [], directory, saved, access, remote };
  }
  const cwd = await realpath(input.cwd ?? process.cwd());
  const root = path.resolve(
    stateDir,
    "oh-my-pi",
    createHash("sha256").update(input.threadId).digest("hex"),
  );
  const directory = saved ? path.dirname(text(saved.sessionFile)) : path.join(root, randomUUID());
  if (saved) {
    if (
      saved.cwd !== cwd ||
      path.dirname(directory) !== root ||
      !path.isAbsolute(text(saved.sessionFile)) ||
      (await realpath(text(saved.sessionFile))) !==
        path.join(
          await realpath(root),
          path.basename(directory),
          path.basename(text(saved.sessionFile)),
        ) ||
      !(await stat(text(saved.sessionFile))).size
    )
      throw new Error("Missing or mismatched oh-my-pi transcript.");
    text(saved.sessionId);
  } else await mkdir(directory, { recursive: true, mode: 0o700 });
  const args = [
    "--mode",
    "rpc-ui",
    "--session-dir",
    directory,
    ...(access ? ["--approval-mode", access] : []),
  ];
  return { targets, cwd, args, directory, saved, access, remote: undefined };
}

export async function getState(request: Request) {
  const state = record(await request({ type: "get_state" }));
  const model = record(state.model);
  return {
    sessionId: text(state.sessionId),
    sessionFile: text(state.sessionFile),
    model: text(model.id),
    subProviderID: text(model.provider),
    thinkingLevel: state.configuredThinkingLevel ?? state.thinkingLevel,
    levels: state.thinkingLevels,
    plan: state.planModeEnabled,
    settled: state.isSettled,
    images: Array.isArray(model.input) && model.input.includes("image"),
  };
}
const restorableLevels = new Set<string>([...OH_MY_PI_THINKING_LEVEL_OPTIONS, "auto"]);

export type State = Awaited<ReturnType<typeof getState>> & {
  readonly effortBeforeOverride?: string;
};

export async function configure(
  request: Request,
  initial: State,
  selection?: ModelSelection,
  plan?: boolean,
  previous?: State,
): Promise<State> {
  if (initial.settled !== true) throw new Error("oh-my-pi is still busy.");
  let state = initial;
  let baseline =
    previous?.model === initial.model && previous.subProviderID === initial.subProviderID
      ? previous.effortBeforeOverride
      : undefined;
  if (selection && selection.provider !== "ohMyPi")
    throw new Error("Wrong model provider for oh-my-pi.");
  if (selection) {
    const model = selection.model === "default" ? state.model : selection.model;
    const provider =
      selection.model === "default"
        ? state.subProviderID
        : (selection.subProviderID ?? state.subProviderID);
    if (state.model !== model || state.subProviderID !== provider) {
      baseline = undefined;
      await request({ type: "set_model", provider, modelId: model });
      state = await getState(request);
    }
    // Clearing an explicit effort in the picker must undo the previous override,
    // not silently keep running the more expensive level for the rest of the session.
    const explicit = selection.options?.thinkingLevel;
    if (
      explicit &&
      baseline === undefined &&
      typeof state.thinkingLevel === "string" &&
      restorableLevels.has(state.thinkingLevel)
    )
      baseline = state.thinkingLevel;
    const level = explicit ?? baseline;
    if (!explicit) baseline = undefined;
    if (level && state.thinkingLevel !== level) {
      const levels =
        state.levels ?? record(await request({ type: "get_available_thinking_levels" })).levels;
      if (!Array.isArray(levels) || !levels.includes(level))
        throw new Error("Unsupported oh-my-pi thinking level.");
      await request({ type: "set_thinking_level", level });
      state = await getState(request);
    }
    if (
      state.model !== model ||
      state.subProviderID !== provider ||
      (level && state.thinkingLevel !== level)
    )
      throw new Error("oh-my-pi did not apply the requested model or effort.");
  }
  if (plan !== undefined && plan !== state.plan) {
    const result = record(
      await request({ type: "prompt", message: plan ? "/plan on" : "/plan off" }),
    );
    if (result.agentInvoked !== false) throw new Error("Unexpected oh-my-pi Plan command outcome.");
    state = await getState(request);
    if (state.plan !== plan) throw new Error("oh-my-pi did not apply Plan mode.");
  }
  if (
    state.sessionId !== initial.sessionId ||
    state.sessionFile !== initial.sessionFile ||
    state.settled !== true
  )
    throw new Error("oh-my-pi changed session or is still busy.");
  return baseline === undefined ? state : { ...state, effortBeforeOverride: baseline };
}

export async function initialize(
  request: Request,
  prepared: Awaited<ReturnType<typeof prepareSession>>,
  input: ProviderSessionStartInput,
) {
  const { saved, directory } = prepared;
  if (saved) {
    const lease = record(
      await request({ type: "get_session_lease", sessionIds: [saved.sessionId] }),
    );
    if (
      !Array.isArray(lease.held) ||
      !Array.isArray(lease.unknown) ||
      lease.held.length ||
      lease.unknown.length
    )
      throw new Error("oh-my-pi session lease is held or unavailable.");
  }
  if (
    saved &&
    record(await request({ type: "switch_session", sessionPath: saved.sessionFile })).cancelled !==
      false
  )
    throw new Error("oh-my-pi resume cancelled.");
  const state = await getState(request);
  if (
    (prepared.remote ? path.posix : path).dirname(state.sessionFile) !== directory ||
    (saved && (saved.sessionId !== state.sessionId || saved.sessionFile !== state.sessionFile))
  )
    throw new Error("Unexpected oh-my-pi session identity.");
  if (saved) {
    const page = record(await request({ type: "get_messages_page", limit: 1 }));
    if (!Array.isArray(page.messages) || !page.messages.length)
      throw new Error("Empty oh-my-pi history on resume.");
  }
  if (
    record(await request({ type: "set_subagent_subscription", level: "events" })).level !== "events"
  )
    throw new Error("Missing oh-my-pi worker subscription.");
  const mode = input.providerModeSelection?.mode?.option;
  const selection =
    saved && (!input.modelSelection || input.modelSelection.model === "default")
      ? {
          ...(input.modelSelection?.provider === "ohMyPi" ? input.modelSelection : {}),
          provider: "ohMyPi" as const,
          model: text(saved.model),
          subProviderID: text(saved.subProviderID),
        }
      : input.modelSelection;
  const previous =
    saved &&
    saved.model === state.model &&
    saved.subProviderID === state.subProviderID &&
    typeof saved.effortBeforeOverride === "string" &&
    restorableLevels.has(saved.effortBeforeOverride)
      ? { ...state, effortBeforeOverride: saved.effortBeforeOverride }
      : undefined;
  return configure(
    request,
    state,
    selection,
    mode === undefined ? undefined : mode === "plan",
    previous,
  );
}

export async function history(request: Request, sessionId: string) {
  const turns: { id: TurnId; items: unknown[] }[] = [];
  let cursor: string | undefined;
  let count = 0;
  do {
    const page = record(
      await request({ type: "get_messages_page", limit: 50, ...(cursor ? { cursor } : {}) }),
    );
    if (
      !Array.isArray(page.messages) ||
      typeof page.totalMessages !== "number" ||
      (page.nextCursor && !page.messages.length) ||
      count + page.messages.length > page.totalMessages
    )
      throw new Error("Invalid oh-my-pi history page.");
    for (const message of page.messages) {
      if (!turns.length || record(message).role === "user")
        turns.push({ id: TurnId.make(`omp-${sessionId}-${count}`), items: [] });
      turns.at(-1)?.items.push(message);
      count++;
    }
    cursor = page.nextCursor === undefined ? undefined : text(page.nextCursor);
    if (!cursor && count !== page.totalMessages) throw new Error("Incomplete oh-my-pi history.");
  } while (cursor);
  return turns;
}
