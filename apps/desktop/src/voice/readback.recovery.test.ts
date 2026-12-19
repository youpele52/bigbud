import { afterEach, expect, it, vi } from "vitest";
import { fixture, input, tick } from "./readback.fixture";

afterEach(() => {
  vi.useRealTimers();
});

it("retries the latest stable cursor once after 500ms even with continuous revisions", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { worker, send } = fixture();
  worker.phrase.mockResolvedValue({ type: "waiting", offset: 0 });
  await send(input);
  await tick();
  await vi.advanceTimersByTimeAsync(400);
  await send({ ...input, revision: 2, text: "Still writing" });
  await tick();
  await vi.advanceTimersByTimeAsync(99);
  expect(worker.phrase).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(worker.phrase).toHaveBeenCalledTimes(3);
  expect(worker.phrase.mock.calls.at(-1)?.[0].text).toBe("Still writing");
  await vi.advanceTimersByTimeAsync(2000);
  expect(worker.phrase).toHaveBeenCalledTimes(3);
});

it("cancels the clause deadline and registration across sleep", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { controller, worker, send } = fixture();
  worker.phrase.mockResolvedValue({ type: "waiting", offset: 0 });
  await send(input);
  await tick();
  controller.suspend(true);
  controller.suspend(false);
  await send({ ...input, revision: 2, final: true });
  await vi.advanceTimersByTimeAsync(1000);
  expect(worker.phrase).toHaveBeenCalledOnce();
  expect(worker.stop).toHaveBeenCalledOnce();
});

it("discards a late scan and refreshes the installed voices on wake", async () => {
  const { controller, worker, send, state } = fixture();
  let finish!: (voices: never[]) => void;
  worker.voices.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const scanning = send({ type: "readback-scan" });
  await tick();
  controller.suspend(true);
  controller.suspend(false);
  await tick();
  finish([]);
  await scanning;
  expect(worker.voices).toHaveBeenCalledTimes(2);
  expect(state.readback?.voices[0]?.id).toBe("sys");
  expect(state.readback?.error).toBeNull();
});

it("recovers a restored explicit voice on a new job without retrying old text", async () => {
  const { worker, send, state } = fixture();
  state.readback!.voice = "sys";
  worker.voices.mockResolvedValueOnce([]);
  await send({ ...input, final: true });
  await tick();
  await send({ ...input, job: "new", turnId: "new", text: "New reply", final: true });
  await tick();
  expect(worker.phrase).toHaveBeenCalledOnce();
  expect(worker.phrase.mock.calls[0]?.[0]).toMatchObject({ text: "New reply", voice: "sys" });
});

it("fences an unspoken registration when a new turn begins", async () => {
  const { worker, send } = fixture();
  await send({ ...input, type: "readback-begin" });
  await send({ ...input, type: "readback-begin", job: "new", turnId: "new" });
  await send({ ...input, final: true });
  await tick();
  expect(worker.phrase).not.toHaveBeenCalled();
});

it("releases UTF-8 window capacity without replaying consumed pages", async () => {
  const { worker, send, state } = fixture();
  const first = "é".repeat(32000);
  const next = "more".repeat(1024);
  const page = { ...input, backendId: "local", messageId: "m", sequence: 0, replay: true };
  await send({ ...page, text: first, sourceOffset: 0 });
  await tick();
  expect(state.readback?.spokenBytes).toBe(64000);
  await send({ ...page, text: next, sourceOffset: 64000, revision: 2 });
  await tick();
  expect(state.readback?.spokenBytes).toBe(68096);
  expect(worker.phrase.mock.calls.at(-1)?.[0]).toMatchObject({ text: next, offset: 0 });
  await send({ ...page, text: "", sourceOffset: 68096, revision: 3, final: true });
  await tick();
  expect(worker.phrase).toHaveBeenCalledTimes(2);
  expect(state.readback?.status).toBe("idle");
});

it("stops on missing pages and rejects late updates to that job", async () => {
  const { worker, send, state } = fixture();
  await send(input);
  await tick();
  await send({ ...input, revision: 2, sourceOffset: 7 });
  await send({ ...input, revision: 3, sourceOffset: 6 });
  await tick();
  expect(state.readback?.status).toBe("idle");
  expect(state.readback?.error).toBeTruthy();
  expect(worker.phrase).toHaveBeenCalledOnce();
});

it("keeps independent backend identities for otherwise identical turns", async () => {
  const { worker, send } = fixture();
  await send({ ...input, backendId: "one", final: true });
  await tick();
  await send({ ...input, backendId: "two", job: "two", final: true });
  await tick();
  expect(worker.phrase).toHaveBeenCalledTimes(2);
});

it("does not refresh or accept speech on wake while locked", async () => {
  const { controller, worker, send } = fixture();
  controller.suspend(true, "lock");
  controller.suspend(true);
  controller.suspend(false);
  await expect(send(input)).rejects.toThrow("Focus");
  expect(worker.voices).not.toHaveBeenCalled();
  controller.suspend(false, "lock");
  await tick();
  expect(worker.voices).toHaveBeenCalledOnce();
});

it("translates an outstanding phrase offset after a rolling page eviction", async () => {
  const { worker, send, state } = fixture();
  let finish!: (value: { type: "spoken"; offset: number }) => void;
  worker.phrase.mockResolvedValueOnce({ type: "spoken", offset: 32000 }).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await send({ ...input, text: "x".repeat(64000) });
  await tick();
  await send({ ...input, revision: 2, sourceOffset: 64000, text: "y".repeat(32000) });
  finish({ type: "spoken", offset: 64000 });
  await tick();
  expect(worker.phrase.mock.calls.at(-1)?.[0].offset).toBe(32000);
  expect(state.readback?.spokenBytes).toBe(96000);
});

it("does not turn completed inline backticks into a block when paging", async () => {
  const { worker, send } = fixture();
  const first = "x".repeat(63000) + "\n```inline``` and more.\n";
  await send({ ...input, text: first });
  await tick();
  const text = "Readable prose. ".repeat(300);
  await send({ ...input, revision: 2, sourceOffset: Buffer.byteLength(first), text });
  await tick();
  expect(worker.phrase.mock.calls.at(-1)?.[0]).toMatchObject({ offset: 0, text });
});

it("retains the open label when eviction cuts through a Markdown link", async () => {
  const { worker, send } = fixture();
  const consumed = "x".repeat(63000) + "\n[Ready.";
  const tail = " More](private-secret) Done.";
  const first = consumed + tail;
  worker.phrase
    .mockResolvedValueOnce({ type: "spoken", offset: Buffer.byteLength(consumed) })
    .mockResolvedValue({ type: "waiting", offset: 0 });
  await send({ ...input, text: first });
  await tick();
  await send({
    ...input,
    revision: 2,
    sourceOffset: Buffer.byteLength(first),
    text: "prose ".repeat(900),
  });
  await tick();
  const request = worker.phrase.mock.calls.at(-1)![0];
  expect(request.text.slice(0, request.offset)).toContain("[");
  expect(request.text.slice(request.offset)).toMatch(/^ More\]\(private-secret\)/);
  await send({ type: "readback-stop", job: input.job });
});

it("retains an open code fence while evicting spoken history", async () => {
  const { worker, send } = fixture();
  const first = "x".repeat(63992) + "\n```js\n";
  await send({ ...input, text: first });
  await tick();
  await send({
    ...input,
    revision: 2,
    sourceOffset: Buffer.byteLength(first),
    text: "secret".repeat(1000),
  });
  await tick();
  expect(worker.phrase.mock.calls.at(-1)?.[0]).toMatchObject({
    offset: 4,
    text: "```\n" + "secret".repeat(1000),
  });
});

it("fails closed when a paused native phrase rejects", async () => {
  const { worker, send, state } = fixture();
  let fail!: (cause: Error) => void;
  worker.phrase.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  await send(input);
  await tick();
  const pause = send({ type: "readback-pause", job: input.job });
  fail(new Error("device unavailable"));
  await pause;
  await tick();
  await send({ type: "readback-resume", job: input.job });
  expect(worker.phrase).toHaveBeenCalledOnce();
  expect(state.readback?.status).toBe("idle");
  expect(state.readback?.error).toBeTruthy();
});

it("does not claim the first enumerated voice is the native default", async () => {
  const { worker, send, state } = fixture();
  await send({ type: "readback-scan" });
  expect(state.readback?.defaultVoiceId).toBe("sys");
  worker.voices.mockResolvedValueOnce([
    { id: "one", name: "First", language: "en-US" },
    { id: "two", name: "Second", language: "en-GB" },
  ]);
  await send({ type: "readback-scan" });
  expect(state.readback?.defaultVoiceId).toBeUndefined();
});

it("releases a stalled page when no safe boundary fits the playback window", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { worker, send, state } = fixture();
  worker.phrase.mockResolvedValue({ type: "waiting", offset: 0 });
  await send({ ...input, text: "[" + "a".repeat(40000) });
  await tick();
  await vi.advanceTimersByTimeAsync(500);
  expect(state.readback?.status).toBe("idle");
  expect(state.readback?.error).toMatch(/safe speech boundary/);
});

it("invalidates an unspoken automatic job when manual replay takes over", async () => {
  const { worker, send } = fixture();
  await send({ ...input, type: "readback-begin" });
  await send({ ...input, replay: true, job: "manual", turnId: "manual", final: true });
  await tick();
  await send({ ...input, final: true });
  await tick();
  expect(worker.phrase).toHaveBeenCalledOnce();
});

it("fences replay when a subsequent page belongs to another message in the same turn", async () => {
  const { worker, send, state } = fixture();
  const page = { ...input, replay: true, messageId: "original", sequence: 0 };
  await send(page);
  await tick();
  await send({ ...page, messageId: "other", revision: 2, sourceOffset: 6 });
  await send({ ...page, revision: 3, sourceOffset: 6 });
  await tick();
  expect(state.readback?.status).toBe("idle");
  expect(state.readback?.error).toBeTruthy();
  expect(worker.phrase).toHaveBeenCalledOnce();
});
