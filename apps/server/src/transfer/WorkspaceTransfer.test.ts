import { describe, expect, it, vi } from "vitest";
import { fixture } from "./WorkspaceTransfer.fixture.ts";
import { WorkspaceTransferDisconnected } from "./WorkspaceTransfer.ts";
import { TRANSFER_LITERAL_MAX_BYTES as limit } from "./transferLiteralSender.ts";

describe("workspace transfer coordinator", () => {
  it("overwrites only the unverified tail after losing a partial write reply", async () => {
    const f = fixture(100000);
    const write = f.writer.write;
    vi.spyOn(f.writer, "write").mockImplementationOnce(async (offset, bytes) => {
      await write(offset, bytes);
      throw new WorkspaceTransferDisconnected();
    });
    await expect(f.run()).rejects.toThrow(WorkspaceTransferDisconnected);
    expect(f.state.current?.prefix.offset).toBe(0);
    expect(f.state.written).toBeGreaterThan(0);
    expect(await f.run()).toMatchObject({ status: "copied" });
    expect(f.staged.equals(f.source)).toBe(true);
  });

  it("never deletes on a mismatched receipt", async () => {
    const f = fixture();
    const publish = f.writer.publish;
    vi.spyOn(f.writer, "publish").mockImplementation(async (prefix) => ({
      ...(await publish(prefix)),
      stagingId: "foreign",
    }));
    const remove = vi.spyOn(f.deps.source, "remove");
    expect(await f.run({ operation: "move" })).toEqual({ status: "publicationUncertain" });
    expect(remove).not.toHaveBeenCalled();
    expect(f.deps.destination.discardOwned).not.toHaveBeenCalled();
  });

  it.each(["destination", "stage", "operation", "prefix"] as const)(
    "does not replay a terminal receipt with a mismatched %s",
    async (field) => {
      const f = fixture();
      const publish = vi.spyOn(f.writer, "publish");
      const remove = vi.spyOn(f.deps.source, "remove");
      await f.run();
      const saved = f.state.current;
      if (saved?.phase !== "finished") throw new Error("Missing terminal checkpoint");
      const receipt = saved.result.receipt;
      if (field === "destination")
        Object.assign(receipt, { endpoint: { ...receipt.endpoint, path: "another-output" } });
      if (field === "stage") Object.assign(receipt, { stagingId: "other-stage" });
      if (field === "operation") Object.assign(saved.result, { status: "moved" });
      if (field === "prefix") Object.assign(saved.prefix, { offset: 0 });
      expect(await f.run()).toEqual({ status: "publicationUncertain" });
      expect(publish).toHaveBeenCalledOnce();
      expect(remove).not.toHaveBeenCalled();
      expect(f.state.offsets).toEqual([0]);
    },
  );

  it("does not repeat removal after a crash at its dispatch boundary", async () => {
    const f = fixture();
    const remove = vi.spyOn(f.deps.source, "remove");
    await f.run({ operation: "move" });
    const checkpoint = f.state.current;
    if (!checkpoint || !f.state.receipt) throw new Error("missing receipt");
    f.state.current = { ...checkpoint, phase: "removing", receipt: f.state.receipt };
    expect(await f.run({ operation: "move" })).toMatchObject({ status: "removalUncertain" });
    expect(remove).toHaveBeenCalledOnce();
    expect(f.state.offsets).toEqual([0]);
  });

  it.each([
    ["local", "local"],
    ["local", "remote"],
    ["remote", "local"],
    ["remote", "remote"],
  ] as const)("copies %s to %s", async (from, to) => {
    const f = fixture();
    Object.assign(f.request.source, { kind: from });
    Object.assign(f.request.destination, { kind: to });
    const authorize = vi.spyOn(f.deps.authority, "authorize");
    expect(await f.run()).toMatchObject({ status: "copied" });
    expect(authorize).toHaveBeenCalledWith(f.request, f.cancel.signal);
    expect(f.staged).toEqual(f.source);
    expect(f.state.current).toMatchObject({
      request: f.request,
      phase: "finished",
      result: { receipt: f.state.receipt },
    });
    expect(JSON.stringify(f.state.current)).not.toMatch(/read-only|write-only|example/);
  });

  it("denies source-only authority before opening either owner", async () => {
    const f = fixture();
    vi.spyOn(f.deps.authority, "authorize").mockRejectedValue(new Error("pair denied"));
    await expect(f.run()).rejects.toThrow("pair denied");
    expect(f.state.signals).toHaveLength(0);
  });

  it("rejects aliases and asks on uncertain replacement", async () => {
    const f = fixture();
    const destination = { ...f.request.destination, version: "existing" };
    await expect(
      f.run({
        destination: { ...destination, fileId: f.request.source.fileId },
        overwrite: "replace",
      }),
    ).rejects.toThrow(/aliased/);
    expect(await f.run({ destination })).toEqual({ status: "overwriteConfirmationRequired" });
    expect(f.state.signals).toHaveLength(0);
  });

  it("bounds reads and drains partial writes before the next read", async () => {
    const size = limit * 12 + 1;
    const f = fixture(size);
    expect(await f.run()).toMatchObject({ status: "copied" });
    expect(f.state.offsets).toEqual(Array.from({ length: 13 }, (_, i) => i * limit));
    expect(f.staged.equals(f.source)).toBe(true);
    expect(f.deps.progress).toHaveBeenLastCalledWith(size, size);
  });

  it.each([0, limit + 1])("rejects invalid write count %i", async (count) => {
    const f = fixture();
    vi.spyOn(f.writer, "write").mockResolvedValue(count);
    await expect(f.run()).rejects.toThrow(/write count/);
    expect(f.deps.destination.discardOwned).toHaveBeenCalledWith(f.state.stage);
  });

  it.each(["cancel", "revoke"] as const)("stops both streams on %s", async (kind) => {
    const f = fixture();
    vi.spyOn(f.writer, "write").mockImplementation(async () => {
      f[kind].abort(new Error("stopped"));
      return 1;
    });
    await expect(f.run()).rejects.toThrow("stopped");
    expect(f.state.signals).toHaveLength(2);
    expect(f.state.signals.every((s) => s.aborted)).toBe(true);
    expect(f.reader.close).toHaveBeenCalledOnce();
    expect(f.writer.close).toHaveBeenCalledOnce();
    expect(f.deps.destination.discardOwned).toHaveBeenCalledWith(f.state.stage);
    expect(f.state.receipt).toBeUndefined();
  });

  it("checks authority again immediately before publication", async () => {
    const f = fixture(0);
    vi.spyOn(f.pair, "recheck").mockImplementation(async (action) => {
      if (action === "publish") throw new Error("revoked");
    });
    await expect(f.run()).rejects.toThrow("revoked");
    expect(f.state.receipt).toBeUndefined();
    expect(f.deps.destination.discardOwned).toHaveBeenCalledOnce();
  });

  it("resumes only a mutually verified prefix and rejects changed scope", async () => {
    const f = fixture(limit + 1);
    const read = f.reader.read;
    vi.spyOn(f.reader, "read")
      .mockImplementationOnce(read)
      .mockRejectedValueOnce(new WorkspaceTransferDisconnected());
    await expect(f.run()).rejects.toThrow(WorkspaceTransferDisconnected);
    expect(f.state.current?.prefix.offset).toBe(limit);
    await expect(f.run({ revision: 2 })).rejects.toThrow(/replay/);
    await expect(f.run({ operation: "move" })).rejects.toThrow(/replay/);
    expect(await f.run()).toMatchObject({ status: "copied" });
    expect(f.state.offsets).toEqual([0, limit]);
    expect(f.deps.destination.discardOwned).not.toHaveBeenCalled();
  });

  it.each(["source", "staged"] as const)(
    "discards owned staging on changed %s prefix",
    async (key) => {
      const f = fixture(limit + 1);
      const read = f.reader.read;
      vi.spyOn(f.reader, "read")
        .mockImplementationOnce(read)
        .mockRejectedValueOnce(new WorkspaceTransferDisconnected());
      await expect(f.run()).rejects.toThrow(WorkspaceTransferDisconnected);
      f[key][0] = 0;
      await expect(f.run()).rejects.toThrow(/integrity/);
      expect(f.deps.destination.discardOwned).toHaveBeenCalledWith(f.state.stage);
      expect(f.state.receipt).toBeUndefined();
    },
  );

  it("rejects changed source version even with identical bytes", async () => {
    const f = fixture();
    const attest = f.reader.attest;
    vi.spyOn(f.reader, "attest")
      .mockImplementationOnce(attest)
      .mockImplementation(async (offset) => ({
        ...(await attest(offset)),
        endpoint: { ...f.request.source, version: "v2" },
      }));
    await expect(f.run()).rejects.toThrow(/identity/);
    expect(f.state.receipt).toBeUndefined();
  });

  it("reconciles a lost publication response without another write or publication", async () => {
    const f = fixture();
    const publish = f.writer.publish;
    const spy = vi.spyOn(f.writer, "publish").mockImplementationOnce(async (prefix) => {
      await publish(prefix);
      throw new WorkspaceTransferDisconnected();
    });
    expect(await f.run()).toEqual({ status: "publicationUncertain" });
    vi.spyOn(f.deps.destination, "reconcile").mockResolvedValueOnce("unknown");
    expect(await f.run()).toEqual({ status: "publicationUncertain" });
    expect(await f.run()).toMatchObject({ status: "copied" });
    expect(spy).toHaveBeenCalledOnce();
    expect(f.state.offsets).toEqual([0]);
    expect(f.deps.destination.discardOwned).not.toHaveBeenCalled();
  });

  it("retries a fenced absent publication without recopying", async () => {
    const f = fixture();
    vi.spyOn(f.writer, "publish").mockRejectedValueOnce(new WorkspaceTransferDisconnected());
    expect(await f.run()).toEqual({ status: "publicationUncertain" });
    expect(await f.run()).toMatchObject({ status: "copied" });
    expect(f.state.offsets).toEqual([0]);
  });

  it.each(["denied", "retained", "removed", "lost"] as const)(
    "never retries moves after removal outcome %s",
    async (outcome) => {
      const f = fixture();
      const remove = vi.spyOn(f.deps.source, "remove");
      if (outcome === "denied")
        vi.spyOn(f.pair, "authorizeRemoval").mockRejectedValue(new Error("denied"));
      if (outcome === "retained") remove.mockResolvedValue("retained");
      if (outcome === "lost") remove.mockRejectedValue(new WorkspaceTransferDisconnected());
      const result = await f.run({ operation: "move" });
      expect(result.status).toBe(
        outcome === "removed" ? "moved" : outcome === "lost" ? "removalUncertain" : "bothCopies",
      );
      expect(await f.run({ operation: "move" })).toEqual(result);
      expect(remove).toHaveBeenCalledTimes(outcome === "denied" ? 0 : 1);
      expect(f.state.offsets).toEqual([0]);
    },
  );
});
