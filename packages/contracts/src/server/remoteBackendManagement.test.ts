import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import {
  RemoteBackendDetails,
  RemoteBackendDetailsInput,
  RemoteBackendStopInput,
  WorkspaceModeConvertInput,
  WorkspaceModeConvertResult,
} from "./remoteBackendManagement";

const details = {
  profileId: "rb-0123456789abcdef0123456789abcdef",
  label: "dev@vps.example",
  executionTargetId: "ssh:host=vps.example&user=dev&port=2222&transport=agent",
  host: { host: "vps.example", user: "dev", port: "2222" },
  version: "0.4.1",
  bootEnabled: false,
  installedAt: "2026-11-17T00:00:00.000Z",
  runState: "running",
  checkedAt: "2026-11-27T00:00:00.000Z",
};

it("details carry host identity with its port and a closed run state", () => {
  expect(Schema.decodeUnknownSync(RemoteBackendDetails)(details)).toEqual(details);
  for (const bad of [
    { ...details, runState: "active" },
    { ...details, host: { host: "vps.example", port: "22a" } },
    { ...details, host: { host: "" } },
    { ...details, profileId: "../x" },
  ])
    expect(() => Schema.decodeUnknownSync(RemoteBackendDetails)(bad)).toThrow();
});

it("inputs need an explicit refresh choice and an exact profile id", () => {
  expect(Schema.decodeUnknownSync(RemoteBackendDetailsInput)({ refresh: true })).toEqual({
    refresh: true,
  });
  expect(() => Schema.decodeUnknownSync(RemoteBackendDetailsInput)({})).toThrow();
  expect(() => Schema.decodeUnknownSync(RemoteBackendStopInput)({ profileId: "a b" })).toThrow();
});

it("conversion names a project and one of the two runtime modes", () => {
  const input = { projectId: "project-1", targetMode: "remote-runtime" };
  expect(Schema.decodeUnknownSync(WorkspaceModeConvertInput)(input)).toEqual(input);
  expect(() =>
    Schema.decodeUnknownSync(WorkspaceModeConvertInput)({ ...input, targetMode: "server" }),
  ).toThrow();
  expect(() =>
    Schema.decodeUnknownSync(WorkspaceModeConvertResult)({
      outcome: "moved",
      mode: "remote-runtime",
      workspaceRoot: "/srv/app",
    }),
  ).toThrow();
});
