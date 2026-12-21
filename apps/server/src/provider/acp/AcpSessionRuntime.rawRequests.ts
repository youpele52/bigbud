import { Effect } from "effect";
import type * as EffectAcpProtocol from "effect-acp/protocol";

/**
 * Keeps the undecoded params of incoming `session/request_permission` requests. effect-acp's
 * generated `RequestPermissionRequest` drops fields it does not know (such as `subject`), so an
 * adapter whose policy needs them reads the raw params here, keyed by `toolCall.toolCallId`.
 * Fed from the protocol logger's incoming `decoded` stage, which runs before dispatch.
 */
const PERMISSION_METHOD = "session/request_permission";
const MAX_RETAINED = 64;

export interface AcpRawPermissionRequestCapture {
  readonly observe: (event: EffectAcpProtocol.AcpProtocolLogEvent) => void;
  /** Returns and forgets the raw params of the latest request for this tool call, if any. */
  readonly take: (toolCallId: string) => Record<string, unknown> | undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function permissionParams(message: unknown): Record<string, unknown> | undefined {
  const record = asRecord(message);
  if (!record) return undefined;
  // RPC-decoded messages use `tag`/`payload`; plain JSON-RPC uses `method`/`params`.
  const method = record.tag ?? record.method;
  if (method !== PERMISSION_METHOD) return undefined;
  return asRecord(record.payload ?? record.params);
}

export function makeAcpRawPermissionRequestCapture(): AcpRawPermissionRequestCapture {
  const retained = new Map<string, Record<string, unknown>>();
  return {
    observe: (event) => {
      if (event.direction !== "incoming" || event.stage !== "decoded") return;
      const messages = Array.isArray(event.payload) ? event.payload : [event.payload];
      for (const message of messages) {
        const params = permissionParams(message);
        const toolCallId = asRecord(params?.toolCall)?.toolCallId;
        if (!params || typeof toolCallId !== "string") continue;
        retained.delete(toolCallId);
        retained.set(toolCallId, params);
        if (retained.size > MAX_RETAINED) {
          const oldest = retained.keys().next().value;
          if (oldest !== undefined) retained.delete(oldest);
        }
      }
    },
    take: (toolCallId) => {
      const params = retained.get(toolCallId);
      retained.delete(toolCallId);
      return params;
    },
  };
}

interface AcpProtocolLoggingOptions {
  readonly logIncoming?: boolean;
  readonly logOutgoing?: boolean;
  readonly logger?: (event: EffectAcpProtocol.AcpProtocolLogEvent) => Effect.Effect<void, never>;
}

/**
 * Protocol logging options that feed `capture` while keeping the caller's logging exactly as it
 * was: incoming events reach the caller's logger (or effect-acp's debug log) only when the caller
 * asked for them.
 */
export function withRawPermissionCapture(
  logging: AcpProtocolLoggingOptions | undefined,
  capture: AcpRawPermissionRequestCapture | undefined,
): AcpProtocolLoggingOptions | undefined {
  if (!capture) return logging;
  const forward = (event: EffectAcpProtocol.AcpProtocolLogEvent) =>
    logging?.logger?.(event) ??
    Effect.logDebug("ACP protocol event").pipe(Effect.annotateLogs({ event }));
  return {
    logIncoming: true,
    ...(logging?.logOutgoing !== undefined ? { logOutgoing: logging.logOutgoing } : {}),
    logger: (event) =>
      Effect.suspend(() => {
        capture.observe(event);
        if (event.direction === "incoming" && !logging?.logIncoming) return Effect.void;
        return forward(event);
      }),
  };
}
