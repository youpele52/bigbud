import { afterEach, describe, expect, it, vi } from "vitest";

import { ContractRpcClient } from "./verify-cua-driver-contract.client.ts";
import { FakeContractChild, fakeMcpProxy } from "./verify-cua-driver-contract.test.helpers.ts";

const reply = (id: number | undefined, result: unknown = {}) => ({ jsonrpc: "2.0", id, result });

describe("verify-cua-driver-contract client framing", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves the raw result and keeps JSON-RPC error objects unstringified", async () => {
    const { child } = fakeMcpProxy((request) =>
      request.method === "fails"
        ? { jsonrpc: "2.0", id: request.id, error: { code: -32000, message: "boom" } }
        : reply(request.id, { ok: true }),
    );
    const client = new ContractRpcClient(child);
    await expect(client.request("works")).resolves.toEqual({ result: { ok: true } });
    await expect(client.request("fails")).resolves.toEqual({
      error: { code: -32000, message: "boom" },
    });
  });

  it("ignores server notifications and reassembles split frames", async () => {
    const child = new FakeContractChild();
    const client = new ContractRpcClient(child);
    const response = client.request("split");
    child.stdout.write('{"jsonrpc":"2.0","method":"notifications/message"}\n{"jsonrpc":"2.0",');
    child.stdout.write('"id":1,"result":{"done":true}}\n');
    await expect(response).resolves.toEqual({ result: { done: true } });
  });

  it("rejects a non-JSON line", async () => {
    const { child } = fakeMcpProxy(() => "not json\n");
    const client = new ContractRpcClient(child);
    await expect(client.request("x")).rejects.toThrow(/non-JSON line/);
    expect(() => client.request("y")).toThrow(/non-JSON line/);
  });

  it("rejects a duplicate response id", async () => {
    const child = new FakeContractChild();
    const client = new ContractRpcClient(child);
    const first = client.request("first");
    const second = client.request("second");
    child.stdout.write(`${JSON.stringify(reply(1))}\n${JSON.stringify(reply(1))}\n`);
    await expect(first).resolves.toEqual({ result: {} });
    await expect(second).rejects.toThrow(/duplicate or late response for id 1/);
    expect(client.protocolFailure?.message).toMatch(/duplicate/);
  });

  it("rejects a response for an unknown id", async () => {
    const { child } = fakeMcpProxy(() => reply(99));
    const client = new ContractRpcClient(child);
    await expect(client.request("x")).rejects.toThrow(/unknown id 99/);
  });

  it("rejects a frame without a usable id or with both result and error", async () => {
    const noId = fakeMcpProxy(() => ({ jsonrpc: "2.0", result: {} }));
    await expect(new ContractRpcClient(noId.child).request("x")).rejects.toThrow(/no usable id/);
    const both = fakeMcpProxy((request) => ({ id: request.id, result: {}, error: {} }));
    await expect(new ContractRpcClient(both.child).request("x")).rejects.toThrow(/exactly one/);
  });

  it("rejects a partial trailing frame when output ends", async () => {
    const child = new FakeContractChild();
    const client = new ContractRpcClient(child);
    const response = client.request("x");
    child.stdout.write('{"jsonrpc":"2.0","id":1,"res');
    child.stdout.end();
    await expect(response).rejects.toThrow(/partial frame/);
  });

  it("rejects pending requests when the proxy exits", async () => {
    const child = new FakeContractChild();
    const client = new ContractRpcClient(child);
    const response = client.request("x");
    child.exit(3, null);
    await expect(response).rejects.toThrow(/exited \(code=3/);
  });

  it("rejects unbounded data without a frame end", async () => {
    const child = new FakeContractChild();
    const client = new ContractRpcClient(child, { maxBufferedBytes: 64 });
    const response = client.request("x");
    child.stdout.write("x".repeat(65));
    await expect(response).rejects.toThrow(/exceeded 64 buffered bytes/);
  });

  it("times out every request and treats a late answer as a protocol fault", async () => {
    vi.useFakeTimers();
    const child = new FakeContractChild();
    const client = new ContractRpcClient(child);
    const response = client.request("slow", undefined, 50);
    const assertion = expect(response).rejects.toThrow(/'slow' \(id 1\) timed out after 50 ms/);
    await vi.advanceTimersByTimeAsync(50);
    await assertion;
    vi.useRealTimers();
    child.stdout.write(`${JSON.stringify(reply(1))}\n`);
    await new Promise((resolve) => setImmediate(resolve));
    expect(client.protocolFailure?.message).toMatch(/late response for id 1/);
  });
});
