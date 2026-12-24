import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";

import { OhMyPiDecoder, type OhMyPiFrame } from "./RpcProcess.frames.ts";
import { spawnOhMyPi } from "./RpcProcess.ts";

const ready = {
  type: "ready",
  protocolVersion: 1,
  supportedProtocolVersions: [1, 2],
  maxFrameBytes: 1024,
  maxReassembledFrameBytes: 4096,
};
const line = (value: unknown) => Buffer.from(JSON.stringify(value) + "\n");
const event = { type: "delta", text: "café" };
const large = { ...event, text: "a".repeat(500) + event.text + "b".repeat(500) };
const bytes = Buffer.from(JSON.stringify(large));
const split = bytes.indexOf(0xc3) + 1;
const chunk = (index: number) => ({
  type: "rpc_chunk",
  chunkId: "c",
  index,
  count: 2,
  byteLength: bytes.length,
  data: (index ? bytes.subarray(split) : bytes.subarray(0, split)).toString("base64"),
});
function decoder() {
  const result = new OhMyPiDecoder();
  result.negotiate(ready);
  result.negotiated = true;
  return result;
}

describe("OMP framing", () => {
  it("joins partial reads, split UTF-8 and multiple frames", () => {
    const input = decoder();
    const frames: OhMyPiFrame[] = [];
    for (const byte of line(chunk(0)))
      input.push(Buffer.from([byte]), (frame) => frames.push(frame));
    input.push(Buffer.concat([line(chunk(1)), line(event)]), (frame) => frames.push(frame));
    input.finish();
    expect(frames).toEqual([large, event]);
  });
  it.each([
    event,
    chunk(0),
    { ...chunk(1), chunkId: "other" },
    { ...chunk(1), count: 3 },
    { ...chunk(1), data: "!" },
    { ...chunk(1), data: "YQ==" },
    { ...chunk(1), byteLength: 4097 },
  ])("rejects malformed or interrupted sequences %#", (bad) => {
    const input = decoder();
    input.push(line(chunk(0)), vi.fn());
    expect(() => input.push(line(bad), vi.fn())).toThrow();
  });
  it("rejects invalid UTF-8, overflows, unsupported negotiation and incomplete output", () => {
    expect(() =>
      decoder().push(Buffer.from([123, 34, 255, 34, 58, 49, 125, 10]), vi.fn()),
    ).toThrow();
    expect(() => decoder().push(Buffer.alloc(1024), vi.fn())).toThrow();
    expect(() => decoder().negotiate({ ...ready, supportedProtocolVersions: [1] })).toThrow();
    for (const partial of [line(chunk(0)), Buffer.from("{")]) {
      const input = decoder();
      input.push(partial, vi.fn());
      expect(() => input.finish()).toThrow(/Incomplete/);
    }
  });
});

// A real subprocess, with no installed CLI, account, profile or network dependency.
const script = `
const send = value => process.stdout.write(JSON.stringify(value)+'\\n');
const reply = (cmd,data) => send({type:'response',command:cmd.type,id:cmd.id,success:true,data});
let held;
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const cmd=JSON.parse(line);
  switch(cmd.type){
    case 'negotiate_protocol':send({type:'dialog'});held=cmd;break;
    case 'answer':reply(held,{protocolVersion:2});break;
    case 'get_state':reply(cmd,{isSettled:true});break;
    case 'hold':held=cmd;break;
    case 'release':reply(cmd,process.argv.slice(1));reply(held,held.id);break;
    case 'fail':send({type:'response',command:cmd.type,id:cmd.id,success:false,error:'denied'});break;
    case 'delayed-exit':process.once('SIGTERM',()=>setTimeout(()=>process.exit(0),100));setInterval(()=>{},1000);reply(cmd,true);break;
    case 'environment':reply(cmd,process.env.OMP_TEST_ENV);break;
    case 'die':process.stdout.write('{',()=>process.exit(1));break;
  }
});
send(${JSON.stringify(ready)});`;

function fixture(signal?: AbortSignal, env?: NodeJS.ProcessEnv) {
  const onExit = vi.fn();
  const started = spawnOhMyPi({
    binaryPath: process.execPath,
    cwd: tmpdir(),
    args: ["-e", script, "--", "--mode", "rpc"],
    onExit,
    onFrame(frame, send) {
      if (frame.type === "dialog") send({ type: "answer" });
    },
    ...(signal ? { signal } : {}),
    ...(env ? { env } : {}),
  });
  return { onExit, started };
}

it("handles startup UI, caller IDs, concurrent out-of-order replies and rejection", async () => {
  const { started, onExit } = fixture();
  const rpc = await started;
  try {
    const held = rpc.request({ type: "hold", id: "prompt" });
    await expect(rpc.request({ type: "hold", id: "prompt" })).rejects.toThrow(/duplicate/);
    await expect(rpc.request({ type: "release" })).resolves.toEqual(["--mode", "rpc"]);
    await expect(held).resolves.toBe("prompt");
    await expect(rpc.request({ type: "fail" })).rejects.toThrow("denied");
    expect(() => rpc.send({ type: "large", data: "x".repeat(4096) })).toThrow(/budget/);
  } finally {
    rpc.close();
    rpc.close();
  }
  await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1));
  await expect(rpc.request({ type: "hold" })).rejects.toThrow(/closed/);
});
it("rejects unresolved requests after partial output and process death", async () => {
  const { started, onExit } = fixture();
  const rpc = await started;
  await expect(rpc.request({ type: "die" })).rejects.toThrow(/Incomplete/);
  await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1));
});
it("cancels probes before spawn and while waiting", async () => {
  const controller = new AbortController();
  const { started, onExit } = fixture(controller.signal);
  const rpc = await started;
  const waiting = rpc.request({ type: "hold" });
  controller.abort();
  await expect(waiting).rejects.toThrow(/aborted/);
  await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1));
  await expect(fixture(controller.signal).started).rejects.toThrow();
});

it("uses the scheduled environment for local launches", async () => {
  const rpc = await fixture(undefined, { OMP_TEST_ENV: "scheduled" }).started;
  try {
    await expect(rpc.request({ type: "environment" })).resolves.toBe("scheduled");
  } finally {
    rpc.close();
  }
});

it.skipIf(process.platform === "win32")(
  "waits for a delayed process exit before close resolves",
  async () => {
    const { started, onExit } = fixture();
    const rpc = await started;
    await rpc.request({ type: "delayed-exit" });
    const stopping = rpc.close();
    expect(rpc.close()).toBe(stopping);
    expect(onExit).not.toHaveBeenCalled();
    await stopping;
    expect(onExit).toHaveBeenCalledOnce();
  },
);
