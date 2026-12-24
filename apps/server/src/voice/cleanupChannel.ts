import { isPlainSummary } from "./summary.ts";
import { randomUUID } from "node:crypto";
import { Socket } from "node:net";
import { Buffer } from "node:buffer";
import { Effect, Layer } from "effect";
import { ServerConfig } from "../startup/config.ts";
import { ServerSettingsService } from "../ws/serverSettings.ts";
import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";
import { bindVoiceDispatch } from "./summaryDispatch.ts";
import { createSummaryGenerator } from "./summaryGenerate.ts";
import { makeSummaryOriginResolver } from "./summaryOrigin.ts";
import { createVoiceCleanupAdapter } from "./cleanupAdapter.ts";

const MAX_FRAME_BYTES = 256 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024;
const MAX_INPUT_BYTES = 8 * 1024;
const MAX_SUMMARY_INPUT_BYTES = 32 * 1024;
const MAX_CANDIDATES = 32;
const MAX_OUTSTANDING = 4;

export interface CleanupCandidate {
  readonly id: number;
  readonly start: number;
  readonly end: number;
}

export interface CleanupRequest {
  readonly fingerprint: string;
  readonly text: string;
  readonly candidates: ReadonlyArray<CleanupCandidate>;
}

export interface SummaryTurn {
  readonly threadId: string;
  readonly turnId: string;
  readonly sessionEpoch: number;
}

function isSummaryTurn(value: unknown): value is SummaryTurn {
  return (
    isRecord(value) &&
    [value.threadId, value.turnId].every(
      (id) => typeof id === "string" && id.length > 0 && id.length <= 256,
    ) &&
    typeof value.sessionEpoch === "number" &&
    Number.isSafeInteger(value.sessionEpoch) &&
    value.sessionEpoch >= 0
  );
}

export interface CleanupChannelHandlers {
  readonly getDestination: (
    signal?: AbortSignal,
  ) => Promise<{ label: string; fingerprint: string } | null>;
  readonly requestCleanup: (input: CleanupRequest, signal: AbortSignal) => Promise<number[]>;
  readonly summaryEpoch: () => number;
  readonly requestSummary: (
    text: string,
    signal: AbortSignal,
    fingerprint: string | null,
    fallback?: SummaryTurn,
  ) => Promise<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isUtf8Boundary(bytes: Buffer, offset: number): boolean {
  return offset === 0 || offset === bytes.length || (bytes[offset]! & 0xc0) !== 0x80;
}

function validateCandidates(
  text: string,
  value: unknown,
): value is ReadonlyArray<CleanupCandidate> {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CANDIDATES) return false;
  const bytes = Buffer.from(text, "utf8");
  const ids = new Set<number>();
  for (const valueCandidate of value) {
    if (!isRecord(valueCandidate)) return false;
    const { id, start, end } = valueCandidate;
    if (
      typeof id !== "number" ||
      !Number.isSafeInteger(id) ||
      id < 0 ||
      typeof start !== "number" ||
      !Number.isSafeInteger(start) ||
      typeof end !== "number" ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start ||
      end > bytes.length ||
      ids.has(id) ||
      !isUtf8Boundary(bytes, start) ||
      !isUtf8Boundary(bytes, end)
    )
      return false;
    ids.add(id);
  }
  return true;
}

function response(requestId: string, ok: boolean, value?: unknown): string {
  const json = JSON.stringify({ requestId, ok, ...(ok ? { value } : {}) });
  return Buffer.byteLength(json) <= MAX_RESPONSE_BYTES
    ? `${json}\n`
    : `${JSON.stringify({ requestId, ok: false })}\n`;
}

function makeRequest(value: unknown): Record<string, unknown> | null {
  if (
    !isRecord(value) ||
    typeof value.requestId !== "string" ||
    value.requestId.length > 64 ||
    !["destination", "cleanup", "summary-begin", "summary", "cancel"].includes(
      String(value.operation),
    )
  )
    return null;
  return value;
}

/** Attach to the dedicated inherited duplex pipe for the locally owned server process. */
export function serveCleanupChannel(socket: Socket, handlers: CleanupChannelHandlers): () => void {
  const active = new Map<string, AbortController>();
  let buffered = Buffer.alloc(0);
  let closed = false;
  let summarizing: AbortController | undefined;
  let registering: AbortController | undefined;
  let lease:
    | {
        fingerprint: string | null;
        fallback: SummaryTurn | undefined;
        binding: string;
        ticket: string;
        epoch: number;
      }
    | undefined;
  const send = (frame: string) => {
    if (!closed && !socket.destroyed) socket.write(frame);
  };
  const handle = async (line: Buffer) => {
    if (line.length > MAX_FRAME_BYTES) return;
    let decoded: unknown;
    try {
      decoded = JSON.parse(line.toString("utf8"));
    } catch {
      return;
    }
    const request = makeRequest(decoded);
    if (!request) return;
    const id = request.requestId as string;
    if (request.operation === "cancel") {
      if (typeof request.targetRequestId === "string") active.get(request.targetRequestId)?.abort();
      return;
    }
    if (active.has(id) || active.size >= MAX_OUTSTANDING) {
      send(response(id, false));
      return;
    }
    if (request.operation === "destination") {
      try {
        send(response(id, true, await handlers.getDestination()));
      } catch {
        send(response(id, false));
      }
      return;
    }
    if (request.operation === "summary-begin") {
      if (typeof request.binding !== "string" || !/^[a-f0-9]{64}$/.test(request.binding))
        return send(response(id, false));
      const fallback = request.fallback;
      if (fallback !== undefined && !isSummaryTurn(fallback)) return send(response(id, false));
      summarizing?.abort();
      registering?.abort();
      lease = undefined;
      const controller = new AbortController();
      registering = controller;
      active.set(id, controller);
      try {
        const epoch = handlers.summaryEpoch();
        const selected = await handlers.getDestination(controller.signal).catch(() => null);
        if (
          (!selected && !fallback) ||
          controller.signal.aborted ||
          epoch !== handlers.summaryEpoch()
        )
          return send(response(id, false));
        lease = {
          binding: request.binding,
          ticket: randomUUID(),
          epoch,
          fingerprint: selected?.fingerprint ?? null,
          fallback,
        };
        send(response(id, true, lease.ticket));
      } catch {
        send(response(id, false));
      } finally {
        if (registering === controller) registering = undefined;
        active.delete(id);
      }
      return;
    }
    if (request.operation === "summary") {
      const registered = lease;
      if (
        !registered ||
        request.binding !== registered.binding ||
        request.ticket !== registered.ticket ||
        registered.epoch !== handlers.summaryEpoch() ||
        summarizing ||
        typeof request.text !== "string" ||
        !request.text.trim() ||
        Buffer.byteLength(request.text, "utf8") > MAX_SUMMARY_INPUT_BYTES
      ) {
        send(response(id, false));
        return;
      }
      const controller = new AbortController();
      active.set(id, controller);
      try {
        lease = undefined;
        summarizing = controller;
        const summary = await handlers.requestSummary(
          request.text,
          controller.signal,
          registered.fingerprint,
          registered.fallback,
        );
        if (
          controller.signal.aborted ||
          registered.epoch !== handlers.summaryEpoch() ||
          !isPlainSummary(summary) ||
          Buffer.byteLength(summary, "utf8") > MAX_RESPONSE_BYTES - 256
        )
          send(response(id, false));
        else send(response(id, true, summary));
      } catch {
        send(response(id, false));
      } finally {
        summarizing = undefined;
        active.delete(id);
      }
      return;
    }
    if (
      typeof request.fingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(request.fingerprint) ||
      typeof request.text !== "string" ||
      Buffer.byteLength(request.text, "utf8") > MAX_INPUT_BYTES ||
      !validateCandidates(request.text, request.candidates)
    ) {
      send(response(id, false));
      return;
    }
    const controller = new AbortController();
    active.set(id, controller);
    try {
      const ids = await handlers.requestCleanup(
        {
          fingerprint: request.fingerprint,
          text: request.text,
          candidates: request.candidates,
        },
        controller.signal,
      );
      const allowed = new Set(request.candidates.map((candidate) => candidate.id));
      if (
        controller.signal.aborted ||
        !Array.isArray(ids) ||
        ids.length > request.candidates.length ||
        new Set(ids).size !== ids.length ||
        ids.some((candidateId) => !Number.isSafeInteger(candidateId) || !allowed.has(candidateId))
      ) {
        send(response(id, false));
      } else {
        send(response(id, true, ids));
      }
    } catch {
      send(response(id, false));
    } finally {
      active.delete(id);
    }
  };
  socket.on("data", (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    if (buffered.length > MAX_FRAME_BYTES && !buffered.includes(0x0a)) {
      socket.destroy();
      return;
    }
    let newline = buffered.indexOf(0x0a);
    while (newline >= 0) {
      const line = buffered.subarray(0, newline);
      buffered = buffered.subarray(newline + 1);
      void handle(line);
      newline = buffered.indexOf(0x0a);
    }
  });
  const close = () => {
    if (closed) return;
    closed = true;
    for (const controller of active.values()) controller.abort();
    active.clear();
    socket.destroy();
  };
  socket.once("close", close);
  socket.once("error", close);
  return close;
}

export const DesktopVoiceCleanupChannelLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    if (config.mode !== "desktop" || config.desktopCleanupFd !== 8) return;
    const socket = yield* Effect.try({
      try: () => new Socket({ fd: config.desktopCleanupFd!, readable: true, writable: true }),
      catch: () => ({ _tag: "CleanupDescriptorUnavailable" as const }),
    }).pipe(Effect.catch(() => Effect.succeed(null)));
    if (!socket) return;
    const settings = yield* ServerSettingsService;
    const registry = yield* ProviderRegistry;
    const resolve = yield* makeSummaryOriginResolver;
    const generate = createSummaryGenerator({
      settings,
      getProviders: () => Effect.runPromise(registry.getProviders),
    });
    const dispatch = bindVoiceDispatch(
      settings,
      resolve,
      generate,
      (selection, signal): Promise<string | null> => adapter.captureLocalSummary(selection, signal),
    );
    const adapter = createVoiceCleanupAdapter({ settings, fallback: dispatch.fallback });
    const close = serveCleanupChannel(socket, adapter);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        close();
        adapter.close();
        dispatch.close();
      }),
    );
  }),
);
