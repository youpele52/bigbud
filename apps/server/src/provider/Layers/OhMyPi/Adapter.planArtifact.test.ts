import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThreadId, TurnId } from "@bigbud/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDialogs } from "./Adapter.dialogs.ts";
import { createOhMyPiEventMapper } from "./Adapter.events.ts";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "omp-plan-"));
});
afterEach(async () => rm(root, { recursive: true, force: true }));
async function fixture(remote = false) {
  const session = { sessionId: "owned", sessionFile: join(root, "owned.jsonl") };
  const path = join(root, "owned", "local", "PLAN.md");
  await mkdir(join(root, "owned", "local"), { recursive: true });
  await writeFile(path, "Reviewed plan");
  const send = vi.fn(),
    publish = vi.fn();
  const dialogs = createDialogs(send, publish, vi.fn(), () => (remote ? undefined : session));
  const mapper = createOhMyPiEventMapper({
    threadId: ThreadId.make("thread"),
    sessionId: session.sessionId,
    sessionEpoch: 1,
  });
  const open = (planFilePath = path) => {
    const frame = {
      type: "extension_ui_request",
      id: "plan",
      method: "select",
      approval: true,
      planFilePath,
      options: ["Approve and execute", "Refine plan"],
    };
    dialogs.open(frame, mapper.map(frame, TurnId.make("turn")));
  };
  const approve = () => dialogs.resolve("plan", undefined, { answer: "Approve and execute" });
  return { path, send, publish, dialogs, open, approve };
}
it("only approves the verified session plan", async () => {
  const f = await fixture();
  f.open();
  await vi.waitFor(() => expect(f.publish).toHaveBeenCalledOnce());
  await f.approve();
  expect(f.send).toHaveBeenCalledWith({
    type: "extension_ui_response",
    id: "plan",
    value: "Approve and execute",
  });
});
it.each(["remote", "outside", "missing", "symlink"])(
  "does not offer unverifiable plans: %s",
  async (kind) => {
    const f = await fixture(kind === "remote");
    const other = join(root, "other-plan.md");
    await writeFile(other, "other");
    if (kind === "missing" || kind === "symlink") await rm(f.path);
    if (kind === "symlink") await symlink(other, f.path);
    f.open(kind === "outside" ? other : f.path);
    await vi.waitFor(() =>
      expect(f.send).toHaveBeenCalledWith({
        type: "extension_ui_response",
        id: "plan",
        cancelled: true,
      }),
    );
    expect(f.publish).not.toHaveBeenCalled();
  },
);
it("cancels if the reviewed artifact changes before approval", async () => {
  const f = await fixture();
  f.open();
  await vi.waitFor(() => expect(f.publish).toHaveBeenCalledOnce());
  await writeFile(f.path, "different replacement plan");
  await expect(f.approve()).rejects.toThrow(/changed/);
  expect(f.send).toHaveBeenCalledWith({
    type: "extension_ui_response",
    id: "plan",
    cancelled: true,
  });
});
it("drops stale approvals while validation is in flight", async () => {
  const f = await fixture();
  f.open();
  await vi.waitFor(() => expect(f.publish).toHaveBeenCalledOnce());
  const confirmation = f.approve();
  f.dialogs.clear();
  await expect(confirmation).rejects.toThrow(/Stale/);
  expect(f.send).not.toHaveBeenCalled();
});
