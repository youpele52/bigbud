import { expect, it } from "vitest";
import { MessageId, ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { withV2RuntimeFixture, type V2RuntimeHttpFixture } from "./Runtime.fixture.ts";
import type { OpencodeV2Runtime } from "./Runtime.ts";
import { addChild } from "./Runtime.subagents.fixture.ts";
import { nativeIdle, nativeLaunch } from "./Runtime.subagents.native.fixture.ts";
import { syncV2SubagentInteractions } from "./Runtime.subagents.interactions.ts";

const modelSelection = {
  provider: "opencodeV2",
  subProviderID: "synthetic-provider",
  model: "synthetic-model",
} as const;

/** Parent whose native history launched `ses_run` with a pending permission and question. */
async function parentWithAskingChild(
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
  const child = addChild(http, session, { id: "ses_run", projectID: session.native.projectID });
  http.permissions.set("ses_run", [
    { id: "per_child", sessionID: "ses_run", action: "shell", resources: ["echo synthetic"] },
  ]);
  http.forms.set("ses_run", [
    {
      id: "frm_child",
      sessionID: "ses_run",
      title: "Choice",
      state: { status: "pending" },
      fields: [{ key: "answer", type: "string", required: true }],
    },
  ]);
  return { threadId, session, child };
}

const replies = (http: V2RuntimeHttpFixture) =>
  http.calls
    .filter((call) => call.pathname.endsWith("/reply"))
    .map((call) => [call.pathname, call.body]);

it("shows a launched subagent's approval and question in the parent, labelled, and replies to the child", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory, events }) => {
    const { threadId, session, child } = await parentWithAskingChild(
      runtime,
      http,
      directory,
      "subagent-asks",
    );
    await syncV2SubagentInteractions(runtime, session, [child], {}, () => {});
    const opened = events.find(
      (event) => event.type === "request.opened" && event.requestId?.startsWith("bbv2-sub:"),
    );
    const form = events.find(
      (event) => event.type === "user-input.requested" && event.requestId?.startsWith("bbv2-sub:"),
    );
    expect(opened).toMatchObject({
      payload: {
        detail: expect.stringContaining("[explore]"),
        args: { nativeSessionId: "ses_run" },
      },
    });
    expect(form).toMatchObject({
      payload: { questions: [{ header: expect.stringContaining("[explore]") }] },
    });
    await runtime.respondPermission(threadId, opened!.requestId!, "decline");
    await runtime.respondForm(threadId, form!.requestId!, { answer: "synthetic choice" });
    expect(replies(http)).toEqual([
      ["/api/session/ses_run/permission/per_child/reply", { decision: "reject" }],
      ["/api/session/ses_run/form/frm_child/reply", { answer: { answer: "synthetic choice" } }],
    ]);
  });
});

it("refuses to answer once the subagent no longer belongs to this parent", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory, events }) => {
    const { threadId, session, child } = await parentWithAskingChild(
      runtime,
      http,
      directory,
      "subagent-moved",
    );
    await syncV2SubagentInteractions(runtime, session, [child], {}, () => {});
    const opened = events.find(
      (event) => event.type === "request.opened" && event.requestId?.startsWith("bbv2-sub:"),
    );
    http.sessions.set("ses_run", { ...child, parentID: "ses_elsewhere" });
    await expect(runtime.respondPermission(threadId, opened!.requestId!, "accept")).rejects.toThrow(
      "no longer belongs",
    );
    expect(replies(http)).toEqual([]);
  });
});

it("ignores children this parent neither launched nor may run", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory, events }) => {
    const threadId = ThreadId.make("subagent-foreign");
    await runtime.start({
      threadId,
      cwd: directory,
      modelSelection,
      runtimeMode: "approval-required",
    });
    const session = runtime.get(threadId);
    const child = addChild(http, session, {
      id: "ses_foreign",
      projectID: session.native.projectID,
    });
    http.permissions.set("ses_foreign", [
      { id: "per_foreign", sessionID: "ses_foreign", action: "shell", resources: ["echo x"] },
    ]);
    await syncV2SubagentInteractions(
      runtime,
      session,
      [child],
      { ses_foreign: { type: "running" } },
      () => {},
    );
    expect(events.some((event) => event.requestId?.startsWith("bbv2-sub:"))).toBe(false);
  });
});
