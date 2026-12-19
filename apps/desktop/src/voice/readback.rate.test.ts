import { expect, it } from "vitest";
import { fixture, input, tick } from "./readback.fixture";

it.each([true, false])(
  "applies live rate changes on the next phrase without stopping (main: %s)",
  async (main) => {
    const { worker, send, state, controller, owner } = fixture();
    let finish!: (result: { type: "spoken"; offset: number }) => void;
    worker.phrase.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await send({ ...input, text: "Hello. Next.", final: true });
    await tick();
    const rate = { type: "readback-rate", rate: 1.6, job: input.job } as const;
    await controller.command(owner, { ...rate, job: "stale" }, () => true, main);
    await controller.command({ ...owner } as typeof owner, rate, () => true, main);
    expect(state.readback?.rate).toBe(1);
    await expect(
      controller.command(owner, { ...rate, rate: 2.1 }, () => true, main),
    ).rejects.toThrow();
    await controller.command(owner, rate, () => true, main);
    expect(state.readback?.rate).toBe(1.6);
    expect(state.readback?.status).toBe("speaking");
    finish({ type: "spoken", offset: 6 });
    await tick();
    expect(worker.phrase.mock.calls.map(([p]) => [p.rate, p.offset])).toEqual([
      [1, 0],
      [1.6, 6],
    ]);
    expect(worker.stop).not.toHaveBeenCalled();
  },
);

it("retains the paused cursor when speed is changed from settings", async () => {
  const { worker, send, state } = fixture();
  await send(input);
  await tick();
  await send({ type: "readback-pause", job: input.job });
  await send({ type: "readback-configure", preferences: { rate: 0.5 } });
  expect(state.readback?.status).toBe("paused");
  await send({ ...input, text: "Café. Next.", revision: 2, final: true });
  await send({ type: "readback-resume", job: input.job });
  await tick();
  expect(worker.phrase.mock.calls.at(-1)?.[0]).toMatchObject({ rate: 0.5, offset: 6 });
  expect(worker.stop).not.toHaveBeenCalled();
});

it("projects replay controls only to the owning window and identifies the replayed message", async () => {
  const { worker, send, state, controller, owner } = fixture();
  worker.phrase.mockResolvedValue({ type: "waiting", offset: 0 });
  await send({ ...input, replay: true });
  await tick();
  const other = controller.stateFor({ ...owner } as typeof owner);
  expect(other.readback?.status).toBe("idle");
  expect(other.readback?.job).toBeUndefined();
  expect(other.readback?.threadId).toBeUndefined();
  expect(controller.stateFor(owner).readback).toMatchObject({
    job: input.job,
    replayMessageId: input.messageId,
    status: "speaking",
  });
  expect(state.readback?.job).toBe(input.job);
  await controller.stop();
});
