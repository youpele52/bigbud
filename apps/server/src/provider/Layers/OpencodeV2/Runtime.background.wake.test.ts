import { expect, it, vi } from "vitest";
import { withV2RuntimeFixture } from "./Runtime.fixture.ts";
import { finishedTurnWithChild } from "./Runtime.providerTurns.fixture.ts";
import { verifyV2BackgroundProjection } from "./Runtime.background.ts";

it.each([
  ["", []],
  [
    " past a model switch and system note",
    [
      { id: "msg_switch", type: "model-switched" },
      { id: "msg_note", type: "system" },
    ],
  ],
])("closes a background turn although a later report woke the parent%s", async (_name, notes) => {
  await withV2RuntimeFixture(async ({ runtime, http, directory }) => {
    const { session, messages, wake } = await finishedTurnWithChild(runtime, http, directory, "w");
    const turn = [...messages];
    const projection = {
      assistants: [],
      idle: turn.at(-1) as never,
      end: turn.length - 1,
      background: { shellIds: [], pending: 0 },
    };
    vi.spyOn(http.client.shell, "list").mockResolvedValue({
      location: { directory: session.native.location.directory },
      data: [],
    });
    messages.push(...(notes as never[]), ...wake.slice(0, 1));
    vi.spyOn(http.client.session, "active").mockResolvedValue({
      [session.native.id]: { type: "running" },
    });
    await expect(verifyV2BackgroundProjection(session, projection, turn, () => {})).resolves.toBe(
      true,
    );
  });
});
