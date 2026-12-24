import { expect, it, vi } from "vitest";
import { WireWriter } from "../../../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { makeSshOwnerClientProductionProviderClient } from "../../../ssh/sshOwnerClient.client.productionProvider.ts";
import { writeProviderLease } from "../../../ssh/sshOwnerClient.codec.providerLease.ts";
import { probeRemoteOhMyPiVersion } from "./Remote.probe.ts";

function owner(stdout: string, code = 0) {
  const queued = vi.fn(async () => ({
    kind: "providerVersion" as const,
    value: { code, stdout, stderr: "private diagnostics" },
  }));
  return { client: makeSshOwnerClientProductionProviderClient(queued), queued };
}

it("binds again after owner loss and probes only the target's omp", async () => {
  const first = owner("omp/19.8.9\n");
  const second = owner("omp/19.9.0");
  const bind = vi
    .fn<
      typeof import("../../../ssh/sshOwnerProductionProviderSource.ts").bindProductionProviderTarget
    >()
    .mockResolvedValueOnce(first.client)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(second.client);
  const probe = () => probeRemoteOhMyPiVersion("host-1", "/srv/work", bind);
  await expect(probe()).resolves.toBe("19.8.9");
  await expect(probe()).rejects.toThrow("No SSH owner");
  await expect(probe()).resolves.toBe("19.9.0");
  expect(bind.mock.calls).toEqual([["host-1"], ["host-1"], ["host-1"]]);
  for (const { queued } of [first, second]) {
    expect(queued.mock.calls).toEqual([
      [
        {
          kind: "providerProbe",
          scope: {
            provider: "ohMyPi",
            cwd: "/srv/work",
            threadId: "remote-host-provider-probe",
            sessionEpoch: 0,
          },
        },
      ],
    ]);
  }
});

it("rejects unsafe paths before binding and refuses non-omp or unsupported output", async () => {
  const bind = vi.fn(async () => undefined);
  await expect(probeRemoteOhMyPiVersion("host", "/srv/../etc", bind)).rejects.toThrow("absolute");
  expect(bind).not.toHaveBeenCalled();
  for (const result of [
    owner("pi v19.8.9"),
    owner("19.8.9"),
    owner("omp/19.8.8"),
    owner("omp/19.8.9", 1),
  ]) {
    await expect(
      probeRemoteOhMyPiVersion("host", "/srv/work", async () => result.client),
    ).rejects.toThrow(/verify|requires stable/);
  }
});

it("encodes independent kind 3 for a probe and lease", () => {
  const scope = {
    provider: "ohMyPi" as const,
    threadId: "probe-omp",
    sessionEpoch: 9,
    cwd: "/srv/work",
  };
  const writer = new WireWriter();
  writeProviderLease(writer, { kind: "providerProbe", scope });
  expect(Buffer.from(writer.finish()).toString("hex")).toBe(
    "82051c0a1a0803120970726f62652d6f6d70180922092f7372762f776f726b",
  );
  for (const extra of [
    { sessionFile: "../file" },
    { ompApproval: "--invalid" },
    { codexHome: "/home/u" },
    { defaultModeUserInput: true },
  ]) {
    expect(() =>
      writeProviderLease(new WireWriter(), {
        kind: "providerProbe",
        scope: { ...scope, ...extra },
      }),
    ).toThrow();
  }
  expect(() =>
    writeProviderLease(new WireWriter(), {
      kind: "providerLeaseOpen",
      scope,
      lease: new Uint8Array(32),
    }),
  ).not.toThrow();
});
