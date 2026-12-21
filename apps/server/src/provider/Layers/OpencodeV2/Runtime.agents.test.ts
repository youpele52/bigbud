import { expect, it, vi } from "vitest";
import { selectPrimaryAgent } from "./Runtime.agents.ts";
import type { V2RuntimeSession } from "./Runtime.types.ts";

function fixture() {
  const list = vi
    .fn()
    .mockResolvedValueOnce({ data: [] })
    .mockResolvedValue({ data: [{ id: "plan", mode: "primary", hidden: false }] });
  const switchAgent = vi.fn().mockResolvedValue(undefined);
  const get = vi.fn().mockResolvedValue({ agent: "plan" });
  const client = { agent: { list }, session: { switchAgent, get } };
  const session = {
    lease: { process: { client } },
    native: { id: "session", location: { directory: "/workspace" } },
  } as unknown as V2RuntimeSession;
  return { session, list, switchAgent, get };
}

it("retries empty startup inventory and reads back the new agent before prompting", async () => {
  const { session, list, switchAgent, get } = fixture();
  const validate = vi.fn();
  await selectPrimaryAgent(session, "plan", validate);
  expect(list).toHaveBeenCalledTimes(2);
  expect(switchAgent).toHaveBeenCalledOnce();
  expect(validate).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenCalledOnce();
  get.mockResolvedValue({ agent: "build" });
  await expect(selectPrimaryAgent(session, "plan", validate)).rejects.toThrow("did not confirm");
});
it("never sends an unavailable agent to switchAgent", async () => {
  const { session, switchAgent } = fixture();
  await expect(selectPrimaryAgent(session, "missing", () => {})).rejects.toThrow("unavailable");
  expect(switchAgent).not.toHaveBeenCalled();
});
