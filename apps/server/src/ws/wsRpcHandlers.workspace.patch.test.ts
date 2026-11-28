import { ProjectWriteFileError } from "@bigbud/contracts/workspace/project.ts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { readWorkspacePatchOutcome } from "../ssh/sshOwnerPickerProof.codec.workspacePatch.ts";
import {
  claimPatchProgress,
  readPatchProgress,
  recordPatchProgress,
} from "../workspace/WorkspaceFilePatch.progress.ts";
import {
  PATCH_MEMORY_MAX_BYTES,
  patchMemoryBudget,
  patchUploadCount,
  receivePatchUploadPart,
} from "../workspace/WorkspaceFilePatch.upload.ts";
import { writePatchAware } from "./wsRpcHandlers.workspace.patch.ts";
import { patchUploadLimit, receiveUploadPart } from "./wsRpcHandlers.workspace.upload.ts";

const A = "client:1";
const B = "client:2";
const patchInput = (operationId: string) => ({
  cwd: "/w",
  relativePath: "a.txt",
  contents: "",
  operationId,
  expectedSha256: "a".repeat(64),
  patch: {
    baseSize: 1,
    resultSha256: "b".repeat(64),
    resultSize: 5,
    edits: [{ offset: 1, deleteLength: 0, insertLength: 4 }],
    inserted: "",
    insertedUpload: true,
  },
});
const part = (owner: string, operationId: string, offset = 0, abort = false) =>
  receivePatchUploadPart({
    owner,
    operationId,
    totalBytes: 4,
    offset,
    data: new Uint8Array(abort ? 0 : 4),
    abort,
    maxBytes: 100,
  });

describe("patch uploads, second review", () => {
  it("discards the upload when writeFile fails before a save takes it (finding 1)", async () => {
    const operationId = `op-${crypto.randomUUID()}`;
    await part(A, operationId);
    const before = patchMemoryBudget.usage().inFlight;
    const failing = writePatchAware(patchInput(operationId), A, () =>
      Effect.fail(new ProjectWriteFileError({ message: "backend refused" })),
    );
    await expect(Effect.runPromise(failing)).rejects.toThrow("backend refused");
    expect(patchUploadCount()).toBe(0);
    expect(patchMemoryBudget.usage().inFlight).toBe(before - 4);
    // A malformed patch is refused before the backend, and its upload is dropped too.
    await part(A, operationId);
    const malformed = { ...patchInput(operationId), expectedSha256: undefined };
    await expect(
      Effect.runPromise(writePatchAware(malformed, A, () => Effect.succeed("never"))),
    ).rejects.toThrow(/base SHA-256/);
    expect(patchUploadCount()).toBe(0);
  });

  it("keeps a save's upload and progress to the connection that opened it (finding 6)", async () => {
    const operationId = `op-${crypto.randomUUID()}`;
    await part(A, operationId);
    await expect(part(B, operationId)).rejects.toThrow(/another connection/);
    expect(await part(B, operationId, 0, true)).toBe(0);
    expect(patchUploadCount()).toBe(1);
    await expect(
      Effect.runPromise(writePatchAware(patchInput(operationId), B, () => Effect.succeed("x"))),
    ).rejects.toThrow(/another connection/);
    expect(patchUploadCount()).toBe(1);
    claimPatchProgress(operationId, A);
    recordPatchProgress(operationId, "uploading", 1, 4);
    expect(readPatchProgress(operationId, A).phase).toBe("uploading");
    expect(readPatchProgress(operationId, B).phase).toBe("idle");
    await part(A, operationId, 0, true);
    expect(patchUploadCount()).toBe(0);
  });

  it("caps uploads by the target and by the memory budget, typed (findings 1 and 3)", async () => {
    expect(patchUploadLimit(undefined)).toBe(0);
    expect(patchUploadLimit("ssh:host=box&transport=direct-ssh")).toBe(256 * 1024 * 1024);
    const local = receiveUploadPart(
      { operationId: "op-local", totalBytes: 4, offset: 0, data: "AAAAAA==" },
      A,
    );
    await expect(Effect.runPromise(local)).rejects.toThrow(/can't save patches/);
    const huge = receivePatchUploadPart({
      owner: A,
      operationId: `op-${crypto.randomUUID()}`,
      totalBytes: PATCH_MEMORY_MAX_BYTES + 1,
      offset: 0,
      data: new Uint8Array(1),
      maxBytes: 1024 * 1024 * 1024,
    });
    await expect(huge).rejects.toMatchObject({ _tag: "PatchUploadTooLargeError" });
  });

  it("decodes the owner's full-slots refusal (finding 12)", () => {
    // Reply 120 with refusal 16 and no upload id.
    const outcome = readWorkspacePatchOutcome(Uint8Array.from([0x10, 0x05, 0x28, 0x10]));
    expect(outcome.value.refusal).toBe("tooManySaves");
  });
});

describe("savePatch holds its bytes as one acquire/release (second review, finding 2)", () => {
  it("releases memory admitted while the save was being interrupted", async () => {
    const { savePatch } = await import("../workspace/WorkspaceFilePatch.save.ts");
    const { Fiber } = await import("effect");
    const baseline = patchMemoryBudget.usage().inFlight;
    // Fill the budget so the save's admission waits.
    const hold = await patchMemoryBudget.acquire(PATCH_MEMORY_MAX_BYTES);
    const input = {
      ...patchInput("op-interrupt"),
      patch: {
        ...patchInput("op-interrupt").patch,
        insertedUpload: undefined,
        inserted: "AAAAAA==",
      },
    };
    const fiber = Effect.runFork(
      savePatch({
        input,
        relativePath: "a.txt",
        operation: "test",
        maxBytes: 100,
        port: () => {
          throw new Error("never reached");
        },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const interrupted = Effect.runPromise(Fiber.interrupt(fiber));
    hold();
    await interrupted;
    expect(patchMemoryBudget.usage().inFlight).toBe(baseline);
  });
});
