import { ThreadId } from "@bigbud/contracts";
import * as EffectAcpErrors from "effect-acp/errors";
import { describe, expect, it } from "vitest";

import { ProviderAdapterProcessError } from "../../Errors.ts";
import { ACP_AUTHENTICATE_TIMEOUT_DETAIL } from "../../acp/AcpSessionRuntime.start.ts";
import {
  GROK_BUILD_SIGN_IN_DETAIL,
  grokBuildResumeFailedDetail,
  mapCursorStartError,
} from "./Adapter.startSession.errors.ts";

const THREAD_ID = ThreadId.make("thread-grok-build-start");

describe("mapCursorStartError", () => {
  it("turns an authenticate timeout into a sign-in error that is never revived", () => {
    const error = mapCursorStartError(
      THREAD_ID,
      new EffectAcpErrors.AcpTransportError({
        detail: ACP_AUTHENTICATE_TIMEOUT_DETAIL,
        cause: new Error("timed out"),
      }),
    );
    expect(error).toBeInstanceOf(ProviderAdapterProcessError);
    expect(error).toMatchObject({
      provider: "cursor",
      detail: GROK_BUILD_SIGN_IN_DETAIL,
      failureClass: "auth-or-quota",
    });
  });

  it("keeps the shared mapping for other start failures", () => {
    const error = mapCursorStartError(
      THREAD_ID,
      new EffectAcpErrors.AcpTransportError({ detail: "pipe closed", cause: new Error("eof") }),
    );
    expect(error).not.toBeInstanceOf(ProviderAdapterProcessError);
    expect(error).toMatchObject({ provider: "cursor", method: "session/start" });
  });

  it("explains a Grok Build session that could not be reopened", () => {
    const refused = new EffectAcpErrors.AcpRequestError({
      code: -32002,
      errorMessage: "Session not found",
    });
    expect(
      mapCursorStartError(THREAD_ID, refused, { host: "grok-unified", resuming: true }),
    ).toMatchObject({ detail: grokBuildResumeFailedDetail("Session not found") });
    // A sign-in refusal is not a lost session.
    expect(
      mapCursorStartError(THREAD_ID, EffectAcpErrors.AcpRequestError.authRequired(), {
        host: "grok-unified",
        resuming: true,
      }),
    ).not.toBeInstanceOf(ProviderAdapterProcessError);
    // A fresh start, or the legacy CLI (which falls back to a new session), keeps the shared map.
    for (const context of [
      { host: "grok-unified" as const, resuming: false },
      { host: "legacy-cursor" as const, resuming: true },
    ]) {
      expect(mapCursorStartError(THREAD_ID, refused, context)).not.toBeInstanceOf(
        ProviderAdapterProcessError,
      );
    }
  });
});
