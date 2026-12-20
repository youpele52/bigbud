import { expect, it } from "vitest";
import { enabled, withPrivateContainer } from "./WorkspaceIsolatedRuntime.container.fixture.ts";
import { privateFixtureTurn } from "./WorkspaceIsolatedRuntime.protocol.ts";
import { environment, label, policy, verify } from "./WorkspaceIsolatedRuntime.policy.ts";

// Mutate inspection records only: no unsafe configuration is ever sent to Docker.
it("rejects image, environment, filesystem, network, process and sandbox drift before launch", () => {
  const guest: Parameters<typeof verify>[0] = {
    Image: "fixture",
    Path: "/provider",
    Args: [],
    Mounts: [],
    State: { Status: "created" },
    Config: {
      User: "65534:65534",
      WorkingDir: "/state",
      Hostname: "private-fixture",
      Env: [...environment],
      Tty: false,
      OpenStdin: true,
      Labels: { [label]: "owned" },
    },
    HostConfig: {
      NetworkMode: "none",
      IpcMode: "none",
      PidMode: "",
      Privileged: false,
      ReadonlyRootfs: true,
      SecurityOpt: ["no-new-privileges", `seccomp=${policy}`],
      CapDrop: ["ALL"],
      CapAdd: null,
      PidsLimit: 1,
      Memory: 67108864,
      MemorySwap: 67108864,
      NanoCpus: 500000000,
      RestartPolicy: { Name: "no" },
      Devices: null,
      DeviceRequests: null,
      Ulimits: [
        { Name: "nofile", Hard: 32, Soft: 32 },
        { Name: "core", Hard: 0, Soft: 0 },
      ],
      Binds: null,
      PortBindings: null,
      PublishAllPorts: false,
      LogConfig: { Type: "none" },
    },
  };
  verify(guest, "fixture", "owned");
  const changed = (patch: Partial<typeof guest>) =>
    expect(() => verify({ ...guest, ...patch }, "fixture", "owned")).toThrow(/Unqualified/);
  changed({ Image: "other" });
  changed({ Args: ["unexpected"] });
  changed({ Mounts: [{}] });
  changed({ Config: { ...guest.Config, Env: [...environment, "EXTRA=unexpected"] } });
  for (const delta of [
    { NetworkMode: "bridge" },
    { PortBindings: { unexpected: [] } },
    { PidsLimit: 2 },
    { ReadonlyRootfs: false },
    { Privileged: true },
    { SecurityOpt: [] },
    { CapDrop: [] },
    { Binds: [{}] },
  ])
    changed({ HostConfig: { ...guest.HostConfig, ...delta } });
});

const ready = Buffer.alloc(19);
ready.set([1, 1]);
function frame(data: Buffer, type: number) {
  const copy = Buffer.from(data);
  copy[1] = type;
  return copy;
}

it("binds one synthetic model exchange to one challenge over bounded fragmented stdio", () => {
  const turn = privateFixtureTurn(41);
  expect(turn.feed(ready.subarray(0, 5))).toBeUndefined();
  const request = turn.feed(ready.subarray(5))!;
  expect(request.finish).toBe(false);
  const reply = turn.feed(frame(request.data, 3))!;
  expect(reply.finish).toBe(true);
  expect(reply.data[18]).toBe(42);
  expect(turn.feed(frame(reply.data, 5))).toBeUndefined();
  expect(turn.complete()).toBe(42);
  expect(() => turn.complete()).toThrow();
});

it("rejects replay, extra frames, unknown requests, wrong input and truncated results", () => {
  const foreign = privateFixtureTurn(41).feed(ready)!;
  for (const entry of [ready, frame(foreign.data, 3), frame(foreign.data, 99), Buffer.alloc(20)]) {
    const turn = privateFixtureTurn(41);
    turn.feed(ready);
    expect(() => turn.feed(entry)).toThrow();
    expect(() => turn.complete()).toThrow();
  }
  const changed = privateFixtureTurn(41);
  const request = frame(changed.feed(ready)!.data, 3);
  request[18] = 99;
  expect(() => changed.feed(request)).toThrow();
  const truncated = privateFixtureTurn(41);
  truncated.feed(ready.subarray(0, 18));
  expect(() => truncated.complete()).toThrow();
  expect(() => privateFixtureTurn(255)).toThrow();
});

it.runIf(enabled)(
  "boots a pinned static fixture with no filesystem, process, network or credential channel",
  async () => {
    await withPrivateContainer(async ({ turn, verifyDigest, pin }) => {
      expect(pin).toMatch(/^[a-f0-9]{64}$/u);
      expect(() => verifyDigest("0".repeat(64))).toThrow(/image mismatch/);
      expect(await turn()).toBe(42);
      await expect(turn()).rejects.toThrow(/consumed/);
    });
  },
  60000,
);

it.runIf(enabled).each(["stale", "replay"] as const)(
  "the confined child rejects %s model frames",
  async (fault) => {
    await withPrivateContainer(async ({ turn, state }) => {
      await expect(turn(undefined, fault)).rejects.toThrow(/refused/);
      expect(state()).toMatchObject({ Status: "exited", ExitCode: 77, OOMKilled: false });
      await expect(turn()).rejects.toThrow(/consumed/);
    });
  },
  60000,
);

it.runIf(enabled)(
  "cancels a live private session before delivering its input and does not retry",
  async () => {
    await withPrivateContainer(async ({ turn }) => {
      await expect(turn(undefined, "cancel-after-ready")).rejects.toThrow(
        "Cancelled after readiness",
      );
      await expect(turn()).rejects.toThrow(/consumed/);
    });
  },
  60000,
);

it.runIf(enabled)(
  "does not launch a cancelled admission or retry its transport",
  async () => {
    await withPrivateContainer(async ({ turn, state }) => {
      const stop = new AbortController();
      stop.abort();
      await expect(turn(stop.signal)).rejects.toThrow();
      expect(state().Status).toBe("created");
      await expect(turn()).rejects.toThrow(/consumed/);
    });
  },
  60000,
);
