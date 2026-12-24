import { describe, expect, it } from "vitest";
import { fixture, input, tick } from "./readback.fixture";
const longReply = "word ".repeat(51);
describe("desktop chat readback", () => {
  it("speaks only new bytes, ignores out-of-order events and does not summarize Full", async () => {
    const { worker, send, state, generate } = fixture();
    await send(input);
    await tick();
    await send({ ...input, revision: 2, text: "Café. Next." });
    await tick();
    await send(input);
    await send({ ...input, revision: 3, text: "Café. Next.", final: true });
    await tick();
    await send({ ...input, revision: 4, final: true });
    await tick();
    expect(worker.phrase.mock.calls.map(([p]) => p.offset)).toEqual([0, 6]);
    expect(worker.phrase.mock.calls[0]?.[0]).toMatchObject({
      includeInlineCode: true,
      includeCode: false,
      includePaths: true,
      includeUrls: true,
    });
    expect(generate).not.toHaveBeenCalled();
    expect(state.readback?.status).toBe("idle");
  });
  it("synthesizes only the generated summary once after completion", async () => {
    const { worker, send, generate } = fixture(true);
    await send(input);
    await tick();
    expect(generate).not.toHaveBeenCalled();
    await send({ ...input, text: longReply, revision: 2, final: true });
    await tick();
    await send({ ...input, text: longReply, revision: 3, final: true });
    await tick();
    expect(generate).toHaveBeenCalledOnce();
    expect(worker.phrase.mock.calls.map(([p]) => p.text)).toEqual(["A recap."]);
  });
  it("keeps Full mode for a turn when settings change to Summary", async () => {
    const { worker, send } = fixture(false);
    let finishPhrase!: (value: { type: "spoken"; offset: number }) => void;
    worker.phrase.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishPhrase = resolve;
        }),
    );
    await send({
      type: "readback-begin",
      backendId: "local",
      job: input.job,
      threadId: input.threadId,
      turnId: input.turnId,
      sessionEpoch: input.sessionEpoch,
    });
    await send({ ...input, mode: "full" });
    await tick();
    await send({ type: "readback-configure", preferences: { mode: "summary" } });
    await send({
      type: "readback-begin",
      backendId: "local",
      job: input.job,
      threadId: input.threadId,
      turnId: input.turnId,
      sessionEpoch: input.sessionEpoch,
    });
    expect(worker.stop).not.toHaveBeenCalled();
    finishPhrase({ type: "spoken", offset: Buffer.byteLength(input.text) });
    await tick();
    await send({ ...input, mode: "full", revision: 2, final: true, text: "Café. Next." });
    await tick();
    expect(worker.phrase.mock.calls.map(([phrase]) => phrase.text)).toEqual([
      "Café.",
      "Café. Next.",
    ]);
  });
  it("keeps Summary mode for a turn when settings change to Full and rejects a forged mode", async () => {
    const { worker, send, generate } = fixture(true);
    await send({
      type: "readback-begin",
      backendId: "local",
      job: input.job,
      threadId: input.threadId,
      turnId: input.turnId,
      sessionEpoch: input.sessionEpoch,
    });
    await send({ ...input, mode: "full" });
    expect(generate).not.toHaveBeenCalled();
    await send({ type: "readback-configure", preferences: { mode: "full" } });
    await send({ ...input, text: longReply, mode: "summary", final: true });
    await tick();
    expect(generate).toHaveBeenCalledOnce();
    expect(worker.phrase.mock.calls.map(([phrase]) => phrase.text)).toEqual(["A recap."]);
  });
  it("fences a stopped job even before playback or its begin event arrives", async () => {
    const { worker, send } = fixture();
    await send({ type: "readback-stop", job: input.job });
    await send({
      type: "readback-begin",
      backendId: "local",
      job: input.job,
      threadId: input.threadId,
      turnId: input.turnId,
      sessionEpoch: input.sessionEpoch,
    });
    await send({ ...input, mode: "full" });
    await tick();
    expect(worker.phrase).not.toHaveBeenCalled();
  });
  it("does not fall back to reading the original if generation fails", async () => {
    const { worker, send, generate, state } = fixture(true);
    generate.mockRejectedValueOnce(new Error("unavailable"));
    await send({ ...input, text: longReply, final: true });
    await tick();
    expect(worker.phrase).not.toHaveBeenCalled();
    expect(state.readback?.error).toMatch(/Summary unavailable/);
  });
  it("aborts a late summary when the document loses ownership", async () => {
    const { worker, send, generate, controller, owner } = fixture(true);
    let finish!: (value: string) => void;
    generate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await send({ ...input, text: longReply, final: true });
    await tick();
    await controller.stop(owner);
    expect(generate.mock.calls[0]?.[1].aborted).toBe(true);
    finish("late");
    await tick();
    expect(worker.phrase).not.toHaveBeenCalled();
  });
  it("requires an enabled and acknowledged profile, idle STT and a valid focused document", async () => {
    const { worker, send, controller, owner, state } = fixture();
    state.readback!.acknowledged = false;
    await send(input);
    state.readback!.acknowledged = true;
    state.status = "starting";
    await send(input);
    state.status = "idle";
    state.preferences.paused = true;
    await send(input);
    state.preferences.paused = false;
    controller.suspend(true);
    await expect(send(input)).rejects.toThrow();
    controller.suspend(false);
    await expect(controller.command(owner, input, () => false, true)).rejects.toThrow();
    await controller.command(
      owner,
      { type: "readback-configure", preferences: { enabled: false } },
      () => true,
      false,
    );
    expect(state.readback?.enabled).toBe(true);
    await send({ type: "readback-configure", preferences: { enabled: false } });
    await send(input);
    await tick();
    expect(worker.phrase).not.toHaveBeenCalled();
  });
  it("invalidates an already spoken prefix and ignores later copies", async () => {
    const { worker, send } = fixture();
    await send(input);
    await tick();
    await send({ ...input, text: "Rewritten.", revision: 2 });
    await send({ ...input, revision: 3, final: true });
    await tick();
    expect(worker.phrase).toHaveBeenCalledOnce();
    expect(worker.stop).toHaveBeenCalledOnce();
  });
  it("rejects oversized or malformed revisions and refuses missing explicit voices", async () => {
    const { worker, send, state } = fixture();
    await expect(send({ ...input, text: "é".repeat(32769) })).rejects.toThrow();
    await expect(send({ ...input, revision: 0 })).rejects.toThrow();
    state.readback!.voice = "not-installed";
    await send(input);
    await tick();
    expect(worker.phrase).not.toHaveBeenCalled();
    expect(state.readback?.error).toBeTruthy();
  });
  it("waits for the in-flight phrase boundary before completing pause", async () => {
    const { worker, send, state } = fixture();
    let finishPhrase!: (value: { type: "spoken"; offset: number }) => void;
    worker.phrase.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishPhrase = resolve;
        }),
    );
    await send(input);
    await tick();
    const pause = send({ type: "readback-pause", job: input.job });
    await tick();
    expect(state.readback?.status).toBe("paused");
    expect(worker.phrase).toHaveBeenCalledOnce();
    finishPhrase({ type: "spoken", offset: Buffer.byteLength(input.text) });
    await pause;
    await tick();
    expect(worker.phrase).toHaveBeenCalledOnce();
    expect(worker.stop).not.toHaveBeenCalled();
  });
  it("resumes during an in-flight phrase without repeating its audible boundary", async () => {
    const { worker, send, state } = fixture();
    let finishPhrase!: (value: { type: "spoken"; offset: number }) => void;
    worker.phrase.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishPhrase = resolve;
        }),
    );
    await send(input);
    await tick();
    const pause = send({ type: "readback-pause", job: input.job });
    await tick();
    await send({ type: "readback-resume", job: input.job });
    finishPhrase({ type: "spoken", offset: Buffer.byteLength(input.text) });
    await pause;
    await tick();
    expect(worker.phrase.mock.calls.map(([phrase]) => phrase.offset)).toEqual([0]);
    expect(state.readback?.status).toBe("speaking");
    await send({ ...input, revision: 2, final: true, text: "Café. Next." });
    await tick();
    expect(worker.phrase.mock.calls.map(([phrase]) => phrase.offset)).toEqual([0, 6]);
  });
  it("stops immediately and ignores a late phrase completion", async () => {
    const { worker, send, state, controller, owner } = fixture();
    let finishPhrase!: (value: { type: "spoken"; offset: number }) => void;
    worker.phrase.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishPhrase = resolve;
        }),
    );
    await send(input);
    await tick();
    const pause = send({ type: "readback-pause", job: input.job });
    await tick();
    await controller.stop(owner);
    finishPhrase({ type: "spoken", offset: Buffer.byteLength(input.text) });
    await pause;
    await tick();
    expect(worker.stop).toHaveBeenCalledOnce();
    expect(worker.phrase).toHaveBeenCalledOnce();
    expect(state.readback?.status).toBe("idle");
  });
  it("keeps a cumulative update queued at phrase completion", async () => {
    const { worker, send } = fixture();
    let finishPhrase!: (value: { type: "spoken"; offset: number }) => void;
    worker.phrase.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishPhrase = resolve;
        }),
    );
    await send(input);
    await tick();
    finishPhrase({ type: "spoken", offset: Buffer.byteLength(input.text) });
    const update = send({ ...input, revision: 2, text: "Café. Next." });
    await update;
    await tick();
    expect(worker.phrase.mock.calls.map(([phrase]) => phrase.offset)).toEqual([0, 6]);
  });
  it("does not start another phrase while paused and resumes from the completed boundary", async () => {
    const { worker, send, state } = fixture();
    let finishPhrase!: (value: { type: "spoken"; offset: number }) => void;
    worker.phrase.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishPhrase = resolve;
        }),
    );
    await send(input);
    await tick();
    const pause = send({ type: "readback-pause", job: input.job });
    await tick();
    finishPhrase({ type: "spoken", offset: Buffer.byteLength(input.text) });
    await pause;
    await send({ ...input, revision: 2, final: true, text: "Café. Next." });
    await tick();
    expect(worker.phrase).toHaveBeenCalledOnce();
    await send({ type: "readback-resume", job: input.job });
    await tick();
    expect(worker.phrase.mock.calls[1]?.[0].offset).toBe(6);
    expect(state.readback?.status).toBe("idle");
  });
});

it.each([true, false])(
  "rejects unregistered automatic input even without mode (summary %s)",
  async (summary) => {
    const { controller, owner, worker, generate } = fixture(summary);
    await controller.command(owner, { ...input, final: true }, () => true, true);
    await tick();
    expect(worker.phrase).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  },
);

it("binds automatic input to its original lease, job, backend and turn", async () => {
  const { controller, owner, worker, generate } = fixture(true);
  let valid = true;
  await controller.command(owner, { ...input, type: "readback-begin" }, () => valid, true);
  for (const patch of [
    { job: "other" },
    { turnId: "other" },
    { backendId: "other" },
    { sessionEpoch: 2 },
    { threadId: "other" },
  ]) {
    await controller.command(owner, { ...input, ...patch, final: true }, () => true, true);
    await tick();
  }
  valid = false;
  await controller.command(owner, { ...input, final: true }, () => true, true);
  await controller.command(
    owner,
    { ...input, type: "readback-begin", job: "again" },
    () => true,
    true,
  );
  await controller.command(owner, { ...input, job: "again", final: true }, () => true, true);
  await tick();
  expect(worker.phrase).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
});

it.each([
  ["remote", "https://localhost/"],
  ["local", "https://localhost/?backend=remote"],
] as const)("refuses summaries for %s on %s", async (backendId, url) => {
  const { owner, send, state, generate, worker } = fixture(true);
  owner.getURL = () => url;
  await send({ ...input, backendId, final: true });
  await tick();
  expect(state.readback?.error).toMatch(/Summary unavailable/);
  expect(worker.phrase).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
});

it("refreshes idle voices on device and language changes but not during capture or playback", async () => {
  const { controller, state, worker, send } = fixture();
  await controller.refreshVoices();
  controller.sync();
  expect(worker.voices).toHaveBeenCalledOnce();
  state.preferences = { ...state.preferences, language: "fr" };
  controller.sync();
  await tick();
  expect(worker.voices).toHaveBeenLastCalledWith("fr", expect.any(Function));
  state.status = "starting";
  await controller.refreshVoices();
  expect(worker.voices).toHaveBeenCalledTimes(2);
  state.status = "idle";
  worker.voices.mockResolvedValue([{ id: "fr", name: "System", language: "fr" }]);
  await send(input);
  await tick();
  expect(state.readback?.status).toBe("speaking");
  await controller.refreshVoices();
  expect(worker.voices).toHaveBeenCalledTimes(3);
});

it("does not generate a summary without a matching system voice", async () => {
  const { state, worker, send, generate } = fixture(true);
  worker.voices.mockResolvedValue([{ id: "other", name: "System", language: "fr" }]);
  await send({ ...input, text: longReply, final: true });
  await tick();
  expect(state.readback?.error).toMatch(/Summary unavailable/);
  expect(generate).not.toHaveBeenCalled();
  expect(worker.phrase).not.toHaveBeenCalled();
});
