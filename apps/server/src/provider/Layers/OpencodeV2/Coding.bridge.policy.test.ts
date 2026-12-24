import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { ThreadId, MessageId } from "@bigbud/contracts";
import { withV2RuntimeFixture } from "./Runtime.fixture.ts";
import { OpencodeV2Runtime } from "./Runtime.ts";
import { V2CodingBridge } from "./Coding.bridge.ts";
import { resolveV2FilePython } from "./Coding.files.ts";
import { V2CodingPolicy } from "./Coding.bridge.policy.ts";

type Fixture = Parameters<Parameters<typeof withV2RuntimeFixture>[0]>[0];
type Policy = {
  action: "experimental.tool.auto";
  resource: string;
  effect: "deny" | "allow";
};

const noPolicies = async (): Promise<Policy[]> => [];

/** Auto-accept-edits coding owner whose observed native policy the test controls per turn. */
async function withAutoEditCoding(
  name: string,
  test: (input: {
    readonly events: Fixture["events"];
    readonly directory: string;
    readonly setConfig: (read: () => Promise<Policy[]>) => void;
    readonly reads: () => number;
    readonly write: (callID: string) => Promise<unknown>;
    readonly nextTurn: (label: string) => Promise<void>;
    readonly accept: (requestId: string) => Promise<void>;
    readonly interrupt: () => Promise<unknown>;
    readonly restart: (label: string) => Promise<void>;
  }) => Promise<void>,
) {
  await withV2RuntimeFixture(async ({ runtime: fixture, http, directory, events }) => {
    const profile = fixture.options.config.profileRoot;
    const coding = await V2CodingBridge.open(profile, await resolveV2FilePython(profile));
    const runtime = new OpencodeV2Runtime({
      ...fixture.options,
      codingBridge: coding,
      enableLocalTools: true,
    });
    http.autoComplete = false;
    const threadId = ThreadId.make(name);
    const modelSelection = {
      provider: "opencodeV2",
      subProviderID: "synthetic-provider",
      model: "synthetic-model",
    } as const;
    const send = (label: string) =>
      runtime.send({
        threadId,
        modelSelection,
        requestMessageId: MessageId.make(label),
        input: "synthetic",
      });
    const start = (resumeCursor?: unknown) =>
      runtime.start({
        threadId,
        cwd: directory,
        modelSelection,
        runtimeMode: "auto-accept-edits",
        ...(resumeCursor ? { resumeCursor } : {}),
      });
    try {
      const started = await start();
      await send(`${name}-request`);
      let owner = runtime.get(threadId);
      let reads = 0;
      let read = noPolicies;
      http.client.config.get = async ({ location } = {}) => {
        reads++;
        expect(location?.directory).toBe(owner.native.location.directory);
        return [{ type: "document", info: { policies: await read() } }];
      };
      await test({
        events,
        directory,
        setConfig: (next) => {
          read = next;
        },
        reads: () => reads,
        write: (callID) =>
          coding.invoke({
            action: "write",
            input: { path: `${callID}.txt`, content: callID },
            sessionID: owner.native.id,
            messageID: "assistant",
            callID,
          }),
        nextTurn: async (label) => {
          http.complete(owner.native.id);
          await runtime.reconcile(owner);
          await send(label);
        },
        accept: (requestId) => runtime.respondPermission(threadId, requestId, "accept"),
        interrupt: () => runtime.interrupt(threadId),
        restart: async (label) => {
          http.complete(owner.native.id);
          await runtime.reconcile(owner);
          // Hold the shared process across stop so the restart resumes the same native session.
          const lease = await runtime.options.manager.acquire(runtime.options.config);
          try {
            await runtime.stop(threadId);
            await start(started.resumeCursor);
          } finally {
            await lease.release();
          }
          await send(label);
          owner = runtime.get(threadId);
        },
      });
    } finally {
      coding.close();
      await runtime.close();
    }
  });
}

it.each(["bigbud_write", "bigbud_coding"])(
  "auto edits respect observed policy for %s, read once per turn",
  async (identity) => {
    await withAutoEditCoding(
      `coding-policy-${identity}`,
      async ({ events, directory, setConfig, reads, write, nextTurn, accept }) => {
        const deny: Policy = {
          action: "experimental.tool.auto",
          resource: `${identity}:private/*`,
          effect: "deny",
        };
        setConfig(async () => [{ ...deny, resource: "bigbud_edit:*" }]);
        await expect(write("unrelated")).resolves.toMatchObject({ sha256: expect.any(String) });
        await expect(write("same-turn")).resolves.toMatchObject({ sha256: expect.any(String) });
        expect(reads()).toBe(1);
        expect(events.some((event) => event.type === "request.opened")).toBe(false);

        setConfig(async () => [deny]);
        await nextTurn("coding-policy-deny");
        const pending = write("matching").catch((error: unknown) => error);
        const opened = () => events.find((event) => event.type === "request.opened");
        await expect.poll(opened).toMatchObject({
          payload: {
            sessionApprovalAvailable: false,
            detail: expect.stringMatching(/\(OpenCode policy requires approval\)$/),
          },
        });
        await expect(readFile(path.join(directory, "matching.txt"))).rejects.toThrow();
        await accept(opened()!.requestId!);
        expect(await pending).toMatchObject({ sha256: expect.any(String) });

        setConfig(async () => [deny, { ...deny, resource: `${identity}:*`, effect: "allow" }]);
        await nextTurn("coding-policy-allow");
        await expect(write("covered")).resolves.toMatchObject({ sha256: expect.any(String) });
        expect(events.filter((event) => event.type === "request.opened")).toHaveLength(1);
      },
    );
  },
);

it("an unreadable policy prompts instead of failing or auto-approving, and is retried", async () => {
  await withAutoEditCoding(
    "coding-policy-unreadable",
    async ({ events, directory, setConfig, reads, write, accept }) => {
      setConfig(async () => {
        throw new Error("synthetic config read failure");
      });
      const pending = write("unknown").catch((error: unknown) => error);
      const opened = () => events.find((event) => event.type === "request.opened");
      await expect.poll(opened).toMatchObject({ payload: { sessionApprovalAvailable: false } });
      await expect(readFile(path.join(directory, "unknown.txt"))).rejects.toThrow();
      await accept(opened()!.requestId!);
      expect(await pending).toMatchObject({ sha256: expect.any(String) });

      setConfig(async () => []);
      await expect(write("recovered")).resolves.toMatchObject({ sha256: expect.any(String) });
      expect(reads()).toBe(2);
      expect(events.filter((event) => event.type === "request.opened")).toHaveLength(1);
    },
  );
});

it("cancellation during the policy read propagates with no prompt and no write", async () => {
  await withAutoEditCoding(
    "coding-policy-cancelled",
    async ({ events, directory, setConfig, reads, write, interrupt }) => {
      setConfig(() => new Promise<Policy[]>(() => {}));
      const pending = write("cancelled").catch((error: unknown) => error);
      await expect.poll(reads).toBe(1);
      await interrupt();
      expect(await pending).toBeInstanceOf(Error);
      expect(events.some((event) => event.type === "request.opened")).toBe(false);
      await expect(readFile(path.join(directory, "cancelled.txt"))).rejects.toThrow();
    },
  );
});

it("a rebuilt owner never reuses the previous owner's cached policy", async () => {
  // Pin the turn key so both owners see the same turn: only an owner-scoped cache passes.
  const original = V2CodingPolicy.prototype.requiresApproval;
  const policy = vi
    .spyOn(V2CodingPolicy.prototype, "requiresApproval")
    .mockImplementation(function (this: V2CodingPolicy, _turn, action, signal) {
      return original.call(this, "pinned-turn", action, signal);
    });
  try {
    await withAutoEditCoding(
      "coding-policy-rebuilt",
      async ({ events, directory, setConfig, reads, write, restart, accept }) => {
        await expect(write("before")).resolves.toMatchObject({ sha256: expect.any(String) });
        expect(reads()).toBe(1);
        setConfig(async () => [
          { action: "experimental.tool.auto", resource: "bigbud_write:*", effect: "deny" },
        ]);
        await restart("coding-policy-rebuilt-restart");
        const pending = write("after").catch((error: unknown) => error);
        const opened = () => events.find((event) => event.type === "request.opened");
        await expect.poll(opened).toMatchObject({ payload: { sessionApprovalAvailable: false } });
        expect(reads()).toBe(2);
        expect(policy.mock.contexts[1]).not.toBe(policy.mock.contexts[0]);
        await expect(readFile(path.join(directory, "after.txt"))).rejects.toThrow();
        await accept(opened()!.requestId!);
        expect(await pending).toMatchObject({ sha256: expect.any(String) });
      },
    );
  } finally {
    policy.mockRestore();
  }
});
