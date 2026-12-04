import { expect, it } from "vitest";
import { decodeMessage, WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { writeWorkspaceWrite } from "./sshOwnerClient.codec.workspace.ts";
import { sshOwnerRequestPolicy } from "./sshOwnerClient.client.requestPolicy.ts";
import { readReply } from "./sshOwnerClient.codec.outcome.ts";
import { encodeRequest } from "./sshOwnerClient.codec.ts";
import { bytesValue, uintValue } from "./sshOwnerClient.codec.wire.ts";

const operation = {
  kind: "proofWorkspaceCreate" as const,
  workspaceRoot: "/fixture/workspace",
  relativePath: "folder/file",
  contents: new Uint8Array(48 * 1024),
};
const id = new Uint8Array(32);

it("allows only one exact transfer stage when explicitly enabled", () => {
  const stage = ".bigbud-xfer-0123456789abcdef0123456789abcdef";
  const create = (relativePath: string, transferStage = false) => {
    const writer = new WireWriter();
    writeWorkspaceWrite(writer, {
      kind: "proofWorkspaceCreate",
      workspaceRoot: "/fixture/workspace",
      relativePath,
      contents: new Uint8Array(),
      transferStage,
    });
    return writer.finish();
  };
  expect(() => create(`${stage}/file`)).toThrow();
  const encoded = create(`${stage}/file`, true);
  let transferField: number | undefined;
  decodeMessage(encoded, (field, wire, reader) => {
    if (field === 4) transferField = uintValue(wire, reader);
    else reader.skip(wire);
  });
  expect(transferField).toBe(1);
  expect(() => create("ordinary/file", true)).toThrow();
  for (const path of [
    ".bigbud-xfer-0123456789abcdef0123456789abcdeg/file",
    ".bigbud-other-0123456789abcdef0123456789abcdef/file",
    `${stage}/${stage}/file`,
    `${stage}/.BIGBUD-private/file`,
  ]) {
    expect(() => create(path, true)).toThrow();
  }
  expect(create("ordinary/file").length).toBeGreaterThan(0);
});

it("uses a distinct bounded, mutation-classified request", () => {
  const request = {
    requestId: id,
    ownerEpoch: id,
    generation: id,
    targetId: "fixture",
    operation,
  };
  const fields: number[] = [];
  decodeMessage(encodeRequest(request), (_field, wire, frame) => {
    decodeMessage(bytesValue(wire, frame), (field, wire, reader) => {
      fields.push(field);
      reader.skip(wire);
    });
  });
  expect(fields).toContain(60);
  expect(fields).not.toContain(22);
  expect(sshOwnerRequestPolicy(operation)).toMatchObject({ proofMutation: true });
  for (const invalid of [
    { ...operation, contents: new Uint8Array(operation.contents.length + 1) },
    { ...operation, relativePath: "../file" },
  ]) {
    expect(() => encodeRequest({ ...request, operation: invalid })).toThrow();
  }
});

it("requires one exact create outcome and distinguishes collisions", () => {
  const reply = (bytes: number[]) => {
    const writer = new WireWriter();
    writer.fieldRepeatedMessage(38, new Uint8Array(bytes));
    return readReply(writer.finish()).outcome;
  };
  expect(reply([0x0a, 0])).toEqual({ kind: "proofWorkspaceCreateResult", value: "created" });
  expect(reply([0x12, 0])).toEqual({ kind: "proofWorkspaceCreateResult", value: "alreadyExists" });
  for (const bytes of [[], [0x0a, 0, 0x12, 0], [0x0a, 2, 8, 1], [0x1a, 0]]) {
    expect(() => reply(bytes)).toThrow();
  }
});
