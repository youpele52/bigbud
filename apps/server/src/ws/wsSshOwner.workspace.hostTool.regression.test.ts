/**
 * Regression for 4e45c7cfa7 ("Fixed remote saves on Linux hosts without acl and attr"): a
 * Direct SSH host without getfacl/getfattr answered every patch save `refused hostTool`. These
 * drive the real Direct SSH write path (`writeGuardedDevWorkspaceFile` → `savePatch` → the
 * owner patch port → the owner reply codec) with a fake owner, and pin what the web app relies
 * on: the error is `hostToolUnavailable` with a terminal disposition (nothing written, no
 * commit sent), and the app's one whole-file fallback request is well formed and reaches the
 * guarded whole-file save with the patch's exact result bytes.
 */
import { createHash } from "node:crypto";

import { ProjectWriteFileInput } from "@bigbud/contracts/workspace/project.ts";
import { applyFilePatch, diffBytes } from "@bigbud/shared/filePatch";
import { Effect, Exit, Schema } from "effect";
import { describe, expect, it } from "vitest";

import { WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import type { GuardedWriteResult } from "../ssh/sshOwnerClient.codec.guardedWrite.ts";
import {
  readWorkspacePatchOutcome,
  WORKSPACE_PATCH_REFUSALS,
} from "../ssh/sshOwnerClient.codec.workspacePatch.ts";
import { WorkspaceFileSystemError } from "../workspace/Services/WorkspaceFileSystem.ts";
import { checkPatchInput, PATCH_REFUSAL_COPY } from "../workspace/WorkspaceFilePatch.save.ts";
import {
  type SelectedGuardedWorkspaceWrite,
  writeGuardedDevWorkspaceFile,
} from "./wsSshOwner.workspace.guarded.ts";
import type { OwnerPatchStep } from "./wsSshOwnerProduction.workspace.patch.ts";

const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const encoder = new TextEncoder();
const BASE = "hello\n";
const RESULT = "hello world\n";
const TARGET = "ssh:host=box&transport=direct-ssh";

/** Reply 120 exactly as the Rust owner sends `refused hostTool` from begin (no upload yet). */
function ownerRefusesHostTool() {
  const writer = new WireWriter();
  writer.fieldUint(2, 5);
  writer.fieldUint(5, WORKSPACE_PATCH_REFUSALS.indexOf("hostToolUnavailable"));
  return readWorkspacePatchOutcome(writer.finish()).value;
}

/** A Direct SSH lane whose host lacks every metadata tool; records what reached it. */
function lane(whole: GuardedWriteResult = { kind: "saved", resultSha256: sha(RESULT) }) {
  const steps: OwnerPatchStep["step"][] = [];
  const applied: Array<Parameters<SelectedGuardedWorkspaceWrite["apply"]>[0]> = [];
  const guarded: SelectedGuardedWorkspaceWrite = {
    patch: async (_relativePath, step) => {
      steps.push(step.step);
      return ownerRefusesHostTool();
    },
    apply: async (input) => {
      applied.push(input);
      return whole;
    },
  };
  return { guarded, steps, applied };
}

/** The app's patch request (fileEditDrafts.write.ts) for BASE → RESULT. */
function patchRequest() {
  const patch = diffBytes(encoder.encode(BASE), encoder.encode(RESULT));
  return Schema.decodeUnknownSync(ProjectWriteFileInput)({
    cwd: "/srv/work",
    relativePath: "notes.txt",
    executionTargetId: TARGET,
    expectedSha256: sha(BASE),
    operationId: "file-edit-patch",
    contents: "",
    patch: {
      baseSize: patch.baseSize,
      resultSize: patch.resultSize,
      resultSha256: sha(RESULT),
      edits: patch.edits,
      inserted: Buffer.from(patch.inserted).toString("base64"),
    },
  });
}

/** The app's one fallback: same target and base, a fresh operation id, the patch's result. */
function fallbackRequest(contents: string) {
  const { patch: _patch, ...target } = patchRequest();
  return Schema.decodeUnknownSync(ProjectWriteFileInput)({
    ...target,
    operationId: "file-edit-fallback",
    contents,
  });
}

async function failure(effect: Effect.Effect<unknown, unknown>) {
  const exit = await Effect.runPromiseExit(effect);
  expect(Exit.isFailure(exit)).toBe(true);
  const error = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
  return (error && "error" in error ? error.error : undefined) as WorkspaceFileSystemError;
}

describe("regression 4e45c7cfa7: Direct SSH patch save refused hostTool", () => {
  it("decodes the owner's hostTool refusal as hostToolUnavailable", () => {
    expect(ownerRefusesHostTool()).toMatchObject({ refusal: "hostToolUnavailable", state: 5 });
  });

  it("fails with the web-facing hostToolUnavailable shape, terminal, nothing committed", async () => {
    const { guarded, steps, applied } = lane();
    const error = await failure(writeGuardedDevWorkspaceFile(patchRequest(), "notes.txt", guarded));
    expect(error).toBeInstanceOf(WorkspaceFileSystemError);
    expect(error).toMatchObject({
      refusal: "hostToolUnavailable",
      writeDisposition: "terminal",
      detail: PATCH_REFUSAL_COPY.hostToolUnavailable,
      relativePath: "notes.txt",
      retryable: false,
    });
    expect(error.conflict).not.toBe(true);
    // Refused at begin: no bytes uploaded, never a commit, never the whole-file recipe.
    expect(steps).not.toContain("part");
    expect(steps).not.toContain("commit");
    expect(applied).toEqual([]);
  });

  it("accepts the app's whole-file fallback request and saves the patch's exact result", async () => {
    const request = patchRequest();
    const result = applyFilePatch(encoder.encode(BASE), {
      ...request.patch!,
      inserted: Buffer.from(request.patch!.inserted, "base64"),
    });
    const written = new TextDecoder().decode(result);
    expect(written).toBe(RESULT);
    const fallback = fallbackRequest(written);
    // Not a patch: the server routes it to the guarded whole-file recipe.
    expect(fallback.patch).toBeUndefined();
    expect(typeof checkPatchInput(fallback, 1024)).toBe("string");
    expect(fallback.operationId).not.toBe(request.operationId);
    const { guarded, steps, applied } = lane();
    const saved = await Effect.runPromise(
      writeGuardedDevWorkspaceFile(fallback, "notes.txt", guarded),
    );
    expect(saved).toEqual({ relativePath: "notes.txt", resultSha256: sha(RESULT) });
    expect(steps).toEqual([]);
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({
      relativePath: "notes.txt",
      operationId: "file-edit-fallback",
      baseSha256: sha(BASE),
    });
    expect(Buffer.from(applied[0]!.contents).toString()).toBe(RESULT);
    expect(sha(applied[0]!.contents)).toBe(request.patch!.resultSha256);
  });

  it("reports a refused fallback as terminal, so the app shows the original refusal", async () => {
    const { guarded } = lane({ kind: "terminal" });
    const error = await failure(
      writeGuardedDevWorkspaceFile(fallbackRequest(RESULT), "notes.txt", guarded),
    );
    expect(error).toMatchObject({ writeDisposition: "terminal" });
    expect(error.conflict).not.toBe(true);
  });
});
