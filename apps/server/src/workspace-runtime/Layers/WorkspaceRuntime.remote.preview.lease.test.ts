import { describe, expect, it } from "vitest";

import { fullReadAgent, preview } from "./WorkspaceRuntime.remote.preview.fixtures.ts";
import {
  readRemoteFilePreview,
  REMOTE_AGENT_FULL_READ_PART_BYTES,
  REMOTE_AGENT_FULL_READS_PER_CONNECTION,
} from "./WorkspaceRuntime.remote.preview.ts";

const threeParts = () => new Uint8Array(2 * REMOTE_AGENT_FULL_READ_PART_BYTES + 9).fill(0x63);

describe("remote agent full read: workspace, leases and per-connection slots (E4b review)", () => {
  it("opens the workspace once per read, not before every part", async () => {
    const agent = fullReadAgent({ bytes: threeParts() });
    await expect(preview(agent.client)).resolves.toMatchObject({ truncated: false });
    expect(agent.requests).toHaveLength(3);
    expect(agent.opens()).toBe(1);
  });

  it("opens the workspace again only when the agent no longer knows it", async () => {
    const agent = fullReadAgent({ bytes: threeParts() }, { forgetWorkspaceOnce: true });
    await expect(preview(agent.client)).resolves.toMatchObject({ truncated: false });
    expect(agent.opens()).toBe(2);
    // The refused part is asked again on the same lease; the read does not restart.
    expect(new Set(agent.requests.map((request) => request.readLease)).size).toBe(1);
  });

  it("reports an evicted lease as busy, without restarting the read", async () => {
    const agent = fullReadAgent({ bytes: threeParts() }, { refuseOnce: "READ_LEASE_EVICTED" });
    await expect(preview(agent.client)).rejects.toMatchObject({
      detail: expect.stringContaining("Too many files are being read on this host."),
    });
    expect(agent.requests.filter((request) => request.offset === 0)).toHaveLength(1);
    expect(agent.released).toHaveLength(1);
  });

  it("drops the lease of a read cancelled mid-way", async () => {
    const controller = new AbortController();
    const agent = fullReadAgent(
      { bytes: threeParts() },
      {
        beforePart: ({ offset }) => {
          if (offset > 0) controller.abort(new Error("closed"));
        },
      },
    );
    const read = readRemoteFilePreview({
      resolver: { resolve: async () => agent.client },
      target: "ssh:host=dev&transport=agent",
      open: async () => "workspace",
      preview: { cwd: "/remote/project", relativePath: "logs/big.txt" },
      operationId: "read-1",
      signal: controller.signal,
    });
    await expect(read).rejects.toThrow("closed");
    expect(agent.released).toEqual(["read-1-1"]);
  });

  it("stops waiting for a stalled part as soon as the read is cancelled", async () => {
    const controller = new AbortController();
    const agent = fullReadAgent(
      { bytes: threeParts() },
      {
        beforePart: (request) =>
          request.offset === 0
            ? undefined
            : new Promise<void>((_resolve, reject) => {
                const { signal } = request as { signal?: AbortSignal };
                signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
              }),
      },
    );
    const read = readRemoteFilePreview({
      resolver: { resolve: async () => agent.client },
      target: "ssh:host=dev&transport=agent",
      open: async () => "workspace",
      preview: { cwd: "/remote/project", relativePath: "logs/big.txt" },
      operationId: "read-2",
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(new Error("closed")), 20);
    await expect(read).rejects.toThrow("closed");
    expect(agent.released).toEqual(["read-2-1"]);
  });

  it(`runs at most ${REMOTE_AGENT_FULL_READS_PER_CONNECTION} full reads per connection at once`, async () => {
    let active = 0;
    let peak = 0;
    const gates: Array<() => void> = [];
    const agent = fullReadAgent(
      { bytes: new Uint8Array(REMOTE_AGENT_FULL_READ_PART_BYTES + 1).fill(0x64) },
      {
        beforePart: async ({ offset }) => {
          // Two parts: the second is the last, after which the read gives its slot back.
          if (offset !== 0) return void (active -= 1);
          active += 1;
          peak = Math.max(peak, active);
          await new Promise<void>((resolve) => gates.push(resolve));
        },
      },
    );
    const reads = Array.from({ length: REMOTE_AGENT_FULL_READS_PER_CONNECTION + 2 }, (_, index) =>
      preview(agent.client, `logs/${index}.txt`),
    );
    for (
      let round = 0;
      round < 50 && gates.length < REMOTE_AGENT_FULL_READS_PER_CONNECTION;
      round += 1
    )
      await new Promise((resolve) => setImmediate(resolve));
    expect(gates).toHaveLength(REMOTE_AGENT_FULL_READS_PER_CONNECTION);
    // Release one held read at a time until every read has finished.
    const busy = () => gates.length > 0 || active > 0;
    for (let round = 0; round < 500 && busy(); round += 1) {
      gates.shift()?.();
      await new Promise((resolve) => setImmediate(resolve));
    }
    await Promise.all(reads);
    expect(peak).toBe(REMOTE_AGENT_FULL_READS_PER_CONNECTION);
  });
});
