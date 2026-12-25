import { expect, it } from "vitest";
import { CleanupOperationError } from "../backend/backendCleanupChannel";
import { fixture, input, tick } from "./readback.fixture";

const long = { ...input, text: "word ".repeat(51), final: true };
const noModel =
  "No text generation model is available yet. Finish a chat turn first, or choose one in Settings → AI.";

it.each(["Café, 世界! مرحبا", "слово ".repeat(50), "`code` https://example.com /tmp/file"])(
  "reads complete short replies directly without a usable lease: %s",
  async (text) => {
    const { send, worker, begin, generate } = fixture(true);
    begin.mockResolvedValue(null);
    await send(input);
    await tick();
    expect(worker.phrase).not.toHaveBeenCalled();
    await send({ ...input, text, revision: 2, final: true });
    await tick();
    expect(generate).not.toHaveBeenCalled();
    expect(worker.phrase).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        text,
        final: true,
        includeUrls: true,
        includeCode: false,
        includePaths: true,
      }),
    );
  },
);

it("does not mistake unspaced Chinese prose for one word", async () => {
  const { send, worker, generate } = fixture(true);
  await send({ ...long, text: "今天天气很好。".repeat(51) });
  await tick();
  expect(generate).toHaveBeenCalledOnce();
  expect(worker.phrase.mock.calls[0]?.[0].text).toBe("A recap.");
});

it("rejects a short final page missing its prefix", async () => {
  const { send, worker, generate } = fixture(true);
  await expect(send({ ...input, final: true, sourceOffset: 3 })).rejects.toThrow(/prefix/);
  await tick();
  expect(worker.phrase).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
});

it("binds the lease to the exact turn, whose model is the last fallback", async () => {
  const { send, begin, generate } = fixture(true);
  await send(long);
  await tick();
  expect(begin.mock.calls[0]?.[3]).toEqual({
    threadId: input.threadId,
    turnId: input.turnId,
    sessionEpoch: input.sessionEpoch,
  });
  expect(generate).toHaveBeenCalledOnce();
});

it("allows one explicit full replay only for the owner and failed message", async () => {
  const { send, generate, worker, owner, controller } = fixture(true);
  const other = { ...owner } as typeof owner;
  const replay = { ...long, job: "manual", replay: true };
  await send(replay);
  generate.mockRejectedValueOnce(new Error("unavailable"));
  await send(long);
  await tick();
  expect(controller.stateFor(other).readback?.replayMessageId).toBeUndefined();
  await controller.command(other, replay, () => true, true);
  await send({ ...replay, sessionEpoch: 2 });
  await send({ ...replay, messageId: "another" });
  await send({ ...replay, final: false });
  await tick();
  expect(worker.phrase).not.toHaveBeenCalled();
  await controller.refreshVoices();
  expect(controller.stateFor(owner).readback?.summaryRecovery).toBe(true);
  expect(controller.stateFor(other).readback?.summaryRecovery).toBeUndefined();
  await send(replay);
  await tick();
  expect(controller.stateFor(owner).readback?.summaryRecovery).toBe(false);
  await send({ ...replay, job: "again" });
  await tick();
  expect(worker.phrase.mock.calls.map(([phrase]) => phrase.text)).toEqual([long.text]);
  expect(generate).toHaveBeenCalledOnce();
});

it("binds paged recovery to its original window, document, turn and message", async () => {
  const { controller, owner, worker, generate, send } = fixture(true);
  let valid = true;
  const notice = {
    ...input,
    text: "",
    mode: "summary",
    final: true,
    summaryOverflow: true,
  } as const;
  await controller.command(owner, { ...input, type: "readback-begin" }, () => valid, true);
  await expect(send({ ...notice, text: "partial" })).rejects.toThrow(/Invalid/);
  await send(notice);
  const page = { ...input, replay: true, job: "manual", sourceOffset: 0 };
  const other = { ...owner } as typeof owner;
  expect(controller.stateFor(other).readback?.replayMessageId).toBeUndefined();
  await controller.command(other, page, () => true, true);
  await send({ ...page, turnId: "another" });
  await send({ ...page, messageId: "another" });
  valid = false;
  await send(page);
  await tick();
  expect(generate).not.toHaveBeenCalled();
  expect(worker.phrase).not.toHaveBeenCalled();
});

it.each([
  ["registration", "no-model", noModel],
  ["generation", "no-model", noModel],
  ["generation", undefined, "Could not generate a summary."],
] as const)(
  "explains a %s refusal (%s) without hiding the full reply",
  async (stage, reason, message) => {
    const { send, begin, generate, controller, owner } = fixture(true);
    if (stage === "registration") begin.mockResolvedValue("no-model");
    else generate.mockRejectedValueOnce(new CleanupOperationError(reason));
    await send(long);
    await tick();
    const readback = controller.stateFor(owner).readback;
    expect(readback?.error).toBe(`Summary unavailable. ${message}`);
    expect(readback?.summaryRecovery).toBe(true);
  },
);
