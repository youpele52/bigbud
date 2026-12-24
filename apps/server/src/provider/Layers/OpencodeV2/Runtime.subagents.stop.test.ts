import { expect, it, vi } from "vitest";
import { MessageId, ThreadId } from "@bigbud/contracts/core/baseSchemas";
import type { SessionInboxSynthetic } from "@opencode/client";
import { withV2RuntimeFixture, type V2RuntimeHttpFixture } from "./Runtime.fixture.ts";
import type { OpencodeV2Runtime } from "./Runtime.ts";
import { addChild } from "./Runtime.subagents.fixture.ts";
import { nativeIdle, nativeLaunch } from "./Runtime.subagents.native.fixture.ts";
import { stopV2NativeSubagents, V2_SUBAGENT_STOP_UNCONFIRMED } from "./Runtime.subagents.stop.ts";

const modelSelection = {
  provider: "opencodeV2",
  subProviderID: "synthetic-provider",
  model: "synthetic-model",
} as const;

/** Finished user turn whose native history launched `ses_run`, still running natively. */
async function parentWithRunningChild(
  runtime: OpencodeV2Runtime,
  http: V2RuntimeHttpFixture,
  directory: string,
  name: string,
) {
  const threadId = ThreadId.make(name);
  await runtime.start({ threadId, cwd: directory, modelSelection, runtimeMode: "full-access" });
  http.autoComplete = false;
  await runtime.send({
    threadId,
    modelSelection,
    requestMessageId: MessageId.make(`${name}-request`),
    input: "synthetic",
  });
  const session = runtime.get(threadId);
  http.messages
    .get(session.native.id)!
    .push(nativeLaunch("msg_launch", "ses_run"), nativeIdle("i"));
  http.inbox.set(session.native.id, []);
  await runtime.reconcile(session);
  addChild(http, session, { id: "ses_run" });
  const running = new Set(["ses_run"]);
  vi.spyOn(http.client.session, "active").mockImplementation(async () =>
    Object.fromEntries([...running].map((id) => [id, { type: "running" as const }])),
  );
  return { threadId, session, running };
}

const interrupted = (http: V2RuntimeHttpFixture) =>
  http.calls
    .filter((call) => call.pathname.endsWith("/interrupt"))
    .map((call) => call.pathname.split("/")[3]);

it("Stop interrupts the parent first, then each running child, and cancels queued reports", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory }) => {
    const { threadId, session, running } = await parentWithRunningChild(
      runtime,
      http,
      directory,
      "stop-children",
    );
    const report: SessionInboxSynthetic = {
      id: "msg_queued_report",
      sessionID: session.native.id,
      type: "synthetic",
      delivery: "queue",
      time: { created: 1 },
      payload: { text: "[redacted]", metadata: { source: "subagent", childID: "ses_run" } },
    };
    http.inbox.set(session.native.id, [report]);
    const interrupt = http.client.session.interrupt.bind(http.client.session);
    let blockedWhileStopping: string | undefined;
    vi.spyOn(http.client.session, "interrupt").mockImplementation(async (input, options) => {
      if (input.sessionID === "ses_run") blockedWhileStopping = session.executionBlocked;
      running.delete(input.sessionID);
      return interrupt(input, options);
    });
    await runtime.interrupt(threadId);
    expect(blockedWhileStopping).toBe(V2_SUBAGENT_STOP_UNCONFIRMED);
    expect(interrupted(http)).toEqual([session.native.id, "ses_run"]);
    expect(http.calls.some((call) => call.pathname.endsWith(`/inbox/${report.id}`))).toBe(true);
    expect(session.executionBlocked).toBeUndefined();
  });
});

it("Stop lists again and stops a child that started late", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory }) => {
    const { threadId, session, running } = await parentWithRunningChild(
      runtime,
      http,
      directory,
      "stop-late",
    );
    const interrupt = http.client.session.interrupt.bind(http.client.session);
    vi.spyOn(http.client.session, "interrupt").mockImplementation(async (input, options) => {
      running.delete(input.sessionID);
      // A nested child of the first one starts while it is being stopped.
      if (input.sessionID === "ses_run") {
        addChild(http, session, { id: "ses_nested", parentID: "ses_run" });
        running.add("ses_nested");
      }
      return interrupt(input, options);
    });
    await runtime.interrupt(threadId);
    expect(interrupted(http)).toEqual([session.native.id, "ses_run", "ses_nested"]);
    expect(running.size).toBe(0);
  });
});

it("keeps the thread blocked and says so when a child cannot be confirmed stopped", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory }) => {
    const { threadId, session, running } = await parentWithRunningChild(
      runtime,
      http,
      directory,
      "stop-unconfirmed",
    );
    await expect(stopV2NativeSubagents(session, 300)).rejects.toThrow(V2_SUBAGENT_STOP_UNCONFIRMED);
    expect(session.executionBlocked).toBe(V2_SUBAGENT_STOP_UNCONFIRMED);
    await expect(
      runtime.send({
        threadId,
        modelSelection,
        requestMessageId: MessageId.make("blocked-after-stop"),
        input: "blocked",
      }),
    ).rejects.toThrow(V2_SUBAGENT_STOP_UNCONFIRMED);
    // Once the child is observed idle, a retried Stop confirms it and unblocks the thread.
    running.clear();
    await runtime.interrupt(threadId);
    expect(session.executionBlocked).toBeUndefined();
  });
});

it("never touches children when subagents were neither allowed nor launched by this parent", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory }) => {
    const threadId = ThreadId.make("stop-unrelated");
    await runtime.start({ threadId, cwd: directory, modelSelection, runtimeMode: "full-access" });
    const session = runtime.get(threadId);
    addChild(http, session, { id: "ses_foreign" });
    await runtime.interrupt(threadId);
    expect(interrupted(http)).toEqual([session.native.id]);
    expect(http.calls.some((call) => call.pathname.includes("ses_foreign"))).toBe(false);
  });
});
