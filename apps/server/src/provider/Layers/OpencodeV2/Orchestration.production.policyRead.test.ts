import { expect, it, vi } from "vitest";
import { withV2ProductionThreadTools } from "./Orchestration.production.fixture.ts";
import { V2ThreadBridge } from "./Orchestration.bridge.ts";
import { v2ThreadRegistration } from "./Orchestration.registration.ts";
import { V2RequestFailedError } from "./Client.diagnostics.ts";

// Runtime-checked policy is proven on a mocked empty registry, independent of promotion.
vi.mock("./NativeCompatibility.qualification.registry.ts", () => ({
  V2_NATIVE_RELEASE_QUALIFICATIONS: [],
  V2_NATIVE_RELEASE_INCOMPATIBILITIES: [],
}));

type Fixture = Parameters<Parameters<typeof withV2ProductionThreadTools>[0]>[0];

/** Full access thread tools with a spy on the server-side callback, whose rejection reasons the
 * plugin deliberately hides behind one generic message. */
async function withFullAccessCallbacks(
  test: (f: Fixture, rejections: () => unknown[], threads: () => Promise<number>) => Promise<void>,
) {
  const callback = vi.spyOn(V2ThreadBridge.prototype, "callback");
  try {
    await withV2ProductionThreadTools(
      (f) =>
        test(
          f,
          () =>
            callback.mock.settledResults.flatMap((r) => (r.type === "rejected" ? [r.value] : [])),
          async () => (await f.canonical.run(f.canonical.engine.getReadModel())).threads.length,
        ),
      "full-access",
      "2.4.6",
    );
  } finally {
    callback.mockRestore();
  }
}

const createThread = (f: Fixture, title: string) =>
  f
    .invoke("create_thread", { title, task: "Test an unreadable OpenCode policy" })
    .catch((error: unknown) => error);

it("a transient Full access policy read failure prompts, and dispatches only after a confirmed re-read", async () => {
  await withFullAccessCallbacks(async (f, rejections, threads) => {
    const original = f.http.client.config.get;
    let failing = true;
    f.http.client.config.get = async (...args) => {
      if (failing) throw new Error("synthetic transient failure SERVER-TEXT");
      return original(...args);
    };
    const before = await threads();
    for (const recovered of [false, true]) {
      const start = f.events.length;
      const outcome = createThread(f, `Unknown policy ${recovered}`);
      const opened = () => f.events.slice(start).find((event) => event.type === "request.opened");
      await expect.poll(opened).toMatchObject({
        payload: {
          sessionApprovalAvailable: false,
          detail: "bigbud full-access canonical thread action (OpenCode policy requires approval)",
        },
      });
      expect(await threads()).toBe(before);
      failing = !recovered;
      await f.runtime.respondPermission(f.source.threadId, opened()!.requestId!, "accept");
      if (recovered) expect(await outcome).toMatchObject({ ok: true });
      else
        expect(await outcome).toMatchObject({
          message: "Required bigbud thread-tools integration rejected.",
        });
      expect(await threads()).toBe(before + (recovered ? 1 : 0));
    }
    // Still unreadable after approval: fail closed with a fixed, retryable message only.
    expect(rejections()).toEqual([
      expect.objectContaining({
        message:
          "V2 OpenCode tool policy could not be confirmed after approval; nothing was run. Retry the action.",
      }),
    ]);
    expect(JSON.stringify(rejections().map(String))).not.toContain("SERVER-TEXT");
  });
});

it("a genuine policy violation still blocks the automatic path without a prompt", async () => {
  await withFullAccessCallbacks(async (f, rejections, threads) => {
    const tool = v2ThreadRegistration(f.artifact).tool("create_thread");
    const original = f.http.client.config.get;
    f.http.client.config.get = async (...args) => [
      ...(await original(...args)),
      {
        type: "document",
        info: { policies: [{ action: "tool.use", resource: `${tool}:*`, effect: "deny" }] },
      },
    ];
    const before = await threads();
    expect(await createThread(f, "Denied")).toBeInstanceOf(Error);
    expect(f.events.some((event) => event.type === "request.opened")).toBe(false);
    expect(rejections()).toEqual([
      expect.objectContaining({ reasonCode: "config-source-unverified" }),
    ]);
    expect(await threads()).toBe(before);
  });
});

it("cancellation during the automatic policy read propagates without a prompt", async () => {
  await withFullAccessCallbacks(async (f, rejections, threads) => {
    let reads = 0;
    f.http.client.config.get = () => {
      reads++;
      return new Promise<never>(() => {});
    };
    const before = await threads();
    const outcome = createThread(f, "Cancelled");
    await expect.poll(() => reads).toBe(1);
    await f.runtime.interrupt(f.source.threadId);
    expect(await outcome).toBeInstanceOf(Error);
    await expect.poll(() => rejections().length).toBe(1);
    // The cancelled read itself propagates; it is never converted into "approval required".
    expect(rejections()[0]).toBeInstanceOf(V2RequestFailedError);
    expect(rejections()[0]).toMatchObject({ kind: "cancelled" });
    expect(f.events.some((event) => event.type === "request.opened")).toBe(false);
    expect(await threads()).toBe(before);
  });
});
