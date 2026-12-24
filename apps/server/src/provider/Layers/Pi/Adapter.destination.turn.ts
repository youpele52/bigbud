import { isDeepStrictEqual } from "node:util";
import type { Readable } from "node:stream";
import type { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  dispatchCodexDestination,
  isolatedCodexSpecs,
} from "../../../orchestration-tools/codexThreadDynamicTools.destination.ts";
import type { WorkspaceTurnValue } from "../../../workspace-access/WorkspaceTurn.ts";
import type { IsolatedPiRuntime } from "./Adapter.destination.ts";
import { spawnPrivatePi } from "./Adapter.destination.sandbox.ts";
import { isRecord } from "./Adapter.utils.ts";

interface PrivateStart {
  readonly project: string;
  readonly endpoint: string;
  readonly modelId: string;
}
interface Turn {
  readonly threadId: ThreadId;
  readonly runtime: IsolatedPiRuntime;
  readonly workspace: WorkspaceTurnValue | null;
  readonly prompt: string;
  readonly current: () => boolean;
}
const MAX_FRAME = 2 * 1024 * 1024;
function refused(): never {
  throw new Error("Unverified private Pi response.");
}
async function* messages(stream: Readable) {
  stream.setEncoding("utf8");
  let pending = "";
  for await (const chunk of stream) {
    pending += chunk;
    for (let i = pending.indexOf("\n"); i >= 0; i = pending.indexOf("\n")) {
      const line = pending.slice(0, i);
      if (Buffer.byteLength(line) > MAX_FRAME) refused();
      const value: unknown = JSON.parse(line);
      if (!isRecord(value)) refused();
      pending = pending.slice(i + 1);
      yield value;
    }
    if (pending.length > MAX_FRAME) refused();
  }
  refused();
}

// The native thread and user IDs come from an empty SDK SessionManager. Do not
// release the first completion request until the parent acknowledges this pair.
async function run(
  input: PrivateStart,
  signal: AbortSignal,
  turn?: Turn,
  acknowledge?: () => void,
) {
  const { project, endpoint, modelId } = input;
  const workspace = turn?.workspace;
  const specs =
    workspace || !turn
      ? isolatedCodexSpecs().filter((spec) => spec.name.startsWith("destination_"))
      : [];
  const host = await spawnPrivatePi(project, endpoint, signal, !turn);
  const verify = () => {
    if (
      signal.aborted ||
      (turn && !turn.current()) ||
      host.child.exitCode !== null ||
      host.child.signalCode !== null
    )
      refused();
  };
  const send = (data: unknown) => {
    verify();
    const line = JSON.stringify(data) + "\n";
    if (Buffer.byteLength(line) > MAX_FRAME) refused();
    host.child.stdin.write(line);
  };
  try {
    send({ endpoint, modelId, specs });
    const names = specs.map((spec) => spec.name).toSorted();
    const seen = new Set<string>();
    let session: string | undefined;
    let bound = false;
    for await (const message of messages(host.child.stdout)) {
      verify();
      const { id, type } = message;
      if (!session) {
        if (
          type !== "ready" ||
          typeof id !== "string" ||
          !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(id) ||
          !isDeepStrictEqual(names, message.names)
        )
          refused();
        session = id;
        if (!turn) return "";
        send({ prompt: turn.prompt });
        continue;
      }
      if (!turn) refused();
      if (!bound) {
        if (
          type !== "user" ||
          message.session !== session ||
          typeof id !== "string" ||
          !/^[a-f0-9]{8}$/u.test(id)
        )
          refused();
        if (workspace) {
          const token = workspace.admission;
          if (
            token.signal.aborted ||
            !turn.runtime.bind(token, { nativeThreadId: session, nativeTurnId: id }) ||
            token.native?.nativeThreadId !== session ||
            token.native.nativeTurnId !== id
          )
            refused();
        }
        bound = true;
        send({ id });
        acknowledge?.();
        continue;
      }
      if (type === "done" && typeof message.text === "string" && message.text.trim())
        return message.text;
      const spec = specs.find((candidate) => candidate.name === message.name);
      if (
        type !== "call" ||
        !workspace ||
        !spec?.namespace ||
        typeof id !== "string" ||
        !id.trim() ||
        id.length > 256 ||
        seen.has(id) ||
        seen.size >= 64
      )
        refused();
      seen.add(id);
      const response = await dispatchCodexDestination(
        turn.threadId,
        {
          namespace: spec.namespace,
          tool: spec.name,
          arguments: message.args,
          requestId: id,
          destinationAdmission: workspace.admission,
        },
        workspace.dispatch,
      );
      send({
        id,
        text: response.success
          ? response.contentItems
              .map((item) => (item.type === "inputText" ? item.text : ""))
              .join("\n")
          : "Destination operation refused.",
      });
    }
    return refused();
  } finally {
    await host.close();
  }
}

export function qualifyPi(input: PrivateStart, signal: AbortSignal) {
  return run(input, AbortSignal.any([signal, AbortSignal.timeout(10000)]));
}

export function privatePiTurn(input: PrivateStart, turn: Turn) {
  const started = Promise.withResolvers<void>();
  const controller = new AbortController();
  const token = turn.workspace?.admission;
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(90_000),
    ...(token ? [token.signal] : []),
  ]);
  const interrupt = () => {
    controller.abort();
    token?.revoke();
  };
  const done = run(input, signal, turn, started.resolve)
    .then(
      (text) => ({ state: "completed" as const, text }),
      () => ({
        state:
          controller.signal.aborted || token?.signal.aborted
            ? ("interrupted" as const)
            : ("failed" as const),
        text: "",
      }),
    )
    .finally(() => {
      started.reject(new Error("Private Pi turn not acknowledged."));
      token?.revoke();
    });
  return { started: started.promise, done, interrupt };
}
