import { TerminalHelperSetupAuthority } from "@bigbud/contracts/server/rpc.remoteAgent.ts";
import { ServerInstallRemoteAgentError } from "@bigbud/contracts/server/server.ts";
import { Effect, Exit, Option } from "effect";
import { Headers } from "effect/http";
import { beforeEach, expect, it, vi } from "vitest";
import { verifyProductionTarget } from "../ssh/sshOwnerProductionPicker.ts";
import { setupTerminalHelper } from "../terminal-host/terminalHelper.setup.ts";
import { makeTerminalHelperAuthority, setupTerminalHelperEffect } from "./wsTerminalHelper.ts";

vi.mock("../ssh/sshOwnerProductionPicker.ts", () => ({ verifyProductionTarget: vi.fn() }));
vi.mock("../terminal-host/terminalHelper.setup.ts", () => ({ setupTerminalHelper: vi.fn() }));

const input = { executionTargetId: "ssh:host=dev&user=test&transport=direct-ssh" };
const verified = { ...input, cwd: "/home/test", message: "Verified" };
const installer = { install: vi.fn() };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(verifyProductionTarget).mockResolvedValue(verified);
});

it("admits only trusted local clients, stripping even a replayed capability", async () => {
  const authority = makeTerminalHelperAuthority();
  const local = {
    mode: "desktop",
    remoteClientRouter: false,
    authorized: true,
    trustedLocal: true,
    remoteAddress: Option.some("127.0.0.1"),
  };
  const stamped = authority.authorizeHeaders(Headers.empty, local);
  await Effect.runPromise(
    Effect.gen(function* () {
      const middleware = yield* TerminalHelperSetupAuthority;
      const run = (headers: Headers.Headers) =>
        Effect.exit(middleware(Effect.void as never, { headers } as never));
      expect(Exit.isSuccess(yield* run(stamped))).toBe(true);
      for (const overrides of [
        { mode: "remote" },
        { mode: "mobile" },
        { remoteClientRouter: true },
        { authorized: false },
        { trustedLocal: false },
        { remoteAddress: Option.none<string>() },
        { remoteAddress: Option.some("192.0.2.1") },
      ]) {
        expect(
          Exit.isFailure(
            yield* run(authority.authorizeHeaders(stamped, { ...local, ...overrides })),
          ),
        ).toBe(true);
      }
      expect(
        Exit.isFailure(
          yield* run(
            authority.authorizeHeaders(Headers.set(stamped, "forwarded", "for=proxy"), local),
          ),
        ),
      ).toBe(true);
    }).pipe(Effect.provide(authority.layer), Effect.scoped),
  );
});

it.each(["local", "ssh:host=dev&transport=agent", `${input.executionTargetId}&host=other`])(
  "rejects %s before SSH",
  async (executionTargetId) => {
    expect(
      await Effect.runPromise(
        Effect.flip(setupTerminalHelperEffect({ executionTargetId }, installer)),
      ),
    ).toBeInstanceOf(ServerInstallRemoteAgentError);
    expect(verifyProductionTarget).not.toHaveBeenCalled();
    expect(setupTerminalHelper).not.toHaveBeenCalled();
  },
);

it("fails closed on absent installer, failed verification or a different verified target", async () => {
  vi.mocked(verifyProductionTarget)
    .mockRejectedValueOnce(new Error("untrusted"))
    .mockResolvedValueOnce({ ...verified, executionTargetId: "other" });
  for (const service of [undefined, installer, installer]) {
    expect(
      await Effect.runPromise(Effect.flip(setupTerminalHelperEffect(input, service))),
    ).toBeInstanceOf(ServerInstallRemoteAgentError);
  }
  expect(setupTerminalHelper).not.toHaveBeenCalled();
});

it("reports setup rejection instead of readiness or a full install", async () => {
  vi.mocked(setupTerminalHelper).mockRejectedValueOnce(new Error("unavailable"));
  expect(
    await Effect.runPromise(Effect.flip(setupTerminalHelperEffect(input, installer))),
  ).toBeInstanceOf(ServerInstallRemoteAgentError);
  expect(installer.install).not.toHaveBeenCalled();
});

it("returns readiness after setup on the exact verified target", async () => {
  vi.mocked(setupTerminalHelper).mockResolvedValueOnce(undefined);
  expect(await Effect.runPromise(setupTerminalHelperEffect(input, installer))).toEqual({
    ready: true,
  });
  expect(verifyProductionTarget).toHaveBeenCalledWith(input);
  expect(setupTerminalHelper).toHaveBeenCalledWith(
    input.executionTargetId,
    installer,
    expect.any(AbortSignal),
  );
  expect(installer.install).not.toHaveBeenCalled();
});
