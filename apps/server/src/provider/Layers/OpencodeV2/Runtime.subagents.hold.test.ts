import { expect, it } from "vitest";
import { withV2SettlementFixture } from "./Runtime.settlement.fixture.ts";
import { addChild } from "./Runtime.subagents.fixture.ts";
import { syncV2SubagentInteractions } from "./Runtime.subagents.interactions.ts";

it("admits the next send while a subagent approval is open", async () => {
  await withV2SettlementFixture(async (f) => {
    await f.send("first");
    f.setActive(false);
    const child = addChild(f.http, f.owner, { projectID: f.owner.native.projectID });
    f.http.permissions.set(child.id, [
      { id: "per_child", sessionID: child.id, action: "shell", resources: ["echo synthetic"] },
    ]);
    // Shown as for a child this parent's mode allowed to run.
    const { session, toolPolicy } = f.owner;
    f.owner.session = { ...f.owner.session, runtimeMode: "full-access" };
    Object.assign(f.owner, { toolPolicy: [{ action: "*", resource: "*", effect: "allow" }] });
    await syncV2SubagentInteractions(
      f.runtime,
      f.owner,
      [child],
      { [child.id]: { type: "running" } },
      () => {},
    );
    f.owner.session = session;
    Object.assign(f.owner, { toolPolicy });
    expect(f.events.some((event) => event.requestId?.startsWith("bbv2-sub:"))).toBe(true);
    await f.send("second");
    expect(f.http.calls.filter((call) => call.pathname.endsWith("/prompt"))).toHaveLength(2);
  });
});
