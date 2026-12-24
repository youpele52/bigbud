import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Command from "effect/cli/Command";
import { afterEach, expect, it, vi } from "vitest";
import { peerCommand } from "./cli.peer.ts";

const mocks = vi.hoisted(() => ({
  read: vi.fn(async () => "synthetic public line"),
  fingerprint: `sha256:${"a".repeat(64)}`,
  helper: vi.fn(),
  keys: vi.fn(),
  send: vi.fn(),
}));
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  readFile: mocks.read,
  realpath: mocks.helper,
}));
vi.mock("../peer-orchestration/peerSshKey.ts", () => ({
  parsePeerPublicKey: () => ({ fingerprint: mocks.fingerprint }),
}));
vi.mock("../remote-backend/peerAuthorizedKeys.ts", () => ({
  peerAuthorizedKeysLine: mocks.keys,
  mergePeerAuthorizedKeys: mocks.keys,
  removePeerAuthorizedKeys: mocks.keys,
  updateAuthorizedKeys: mocks.keys,
}));
vi.mock("./cli.mobile.transport.ts", () => ({
  withOwnerSocketCredentials: (
    _id: string,
    _ms: number,
    _failure: unknown,
    run: () => Promise<unknown>,
  ) => run(),
  sendOwnerSocketRequest: mocks.send,
}));

const worker = "a".repeat(32);
const coordinator = "b".repeat(32);
const originalExit = process.exitCode;
afterEach(() => {
  process.exitCode = originalExit;
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
async function grant(...extra: string[]) {
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  process.exitCode = 0;
  const argv = [
    "grant",
    "--authority",
    worker,
    "--coordinator",
    coordinator,
    "--public-key",
    "fixture.pub",
    "--workspace",
    "/work",
    "--provider",
    "codex",
    "--review-project-id",
    "target",
    "--json",
    ...extra,
  ];
  await Effect.runPromise(
    Command.runWith(peerCommand, { version: "fixture" })(argv).pipe(
      Effect.provide(NodeServices.layer),
    ),
  );
  expect(mocks.helper).not.toHaveBeenCalled();
  expect(mocks.keys).not.toHaveBeenCalled();
}

it("sends only a narrow review request with the coordinator fingerprint", async () => {
  mocks.send.mockResolvedValueOnce({
    status: 200,
    text: JSON.stringify({
      grants: [
        {
          grantId: "00000000-0000-4000-8000-000000000001",
          workerAuthorityId: worker,
          coordinatorAuthorityId: coordinator,
          coordinatorKeyFingerprint: mocks.fingerprint,
          actions: ["delegate", "status", "cancel"],
          ceiling: {
            runtimeMode: "approval-required",
            providers: ["codex"],
            workspaceRoots: ["/work"],
          },
          issuedAt: "2026-01-01T00:00:00Z",
          expiresAt: "2026-01-31T00:00:00Z",
          revokedAt: null,
        },
      ],
    }),
  });
  await grant();
  expect(process.exitCode).toBe(0);
  expect(mocks.read).toHaveBeenCalledWith("fixture.pub", "utf8");
  expect(mocks.send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(mocks.send.mock.calls[0]![0].body)).toEqual({
    action: "issue-review",
    authorityId: worker,
    coordinatorAuthorityId: coordinator,
    coordinatorKeyFingerprint: mocks.fingerprint,
    reviewProjectId: "target",
    actions: ["delegate", "status", "cancel"],
    ceiling: { runtimeMode: "approval-required", providers: ["codex"], workspaceRoots: ["/work"] },
    expiresAt: expect.any(String),
  });
});

it.each([
  ["--action", "follow"],
  ["--action", "delegate"],
  ["--provider", "codex"],
  ["--workspace", "/work"],
  ["--runtime-mode", "full-access"],
  ["--authorized-keys", "unused"],
  ["--node", "unused"],
  ["--helper", "unused"],
])("rejects %s %s before reading the public key", async (flag, value) => {
  await grant(flag, value);
  expect(process.exitCode).toBe(1);
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
});

it.each([
  { status: 403, text: '{"refused":"unavailable"}' },
  { status: 200, text: "{}" },
  { status: 200, text: '{"grants":[]}' },
])("never retries as ordinary issuance on $status", async (response) => {
  mocks.send.mockResolvedValueOnce(response);
  await grant();
  expect(process.exitCode).toBe(1);
  expect(mocks.send).toHaveBeenCalledTimes(1);
});
