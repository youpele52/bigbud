import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";

import { expect, it } from "vitest";

import { withProductionV2Owner } from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import type { SshOwnerClientBoundTarget } from "./sshOwnerClient.client.session.types.ts";
import { stepKeyboardInteractiveLogin } from "./sshOwnerProductionKeyboardInteractive.ts";

// Live proof of U26 keyboard-interactive login through a PRODUCTION owner on this host against
// one disposable sshd on a Linux guest with `AuthenticationMethods keyboard-interactive` and a
// two-prompt PAM stack (pam_unix password, then a pam_oath HOTP code):
// BIGBUD_TEST_KBD_TARGET='{"host":…,"port":…,"user":…,"password":…,"hotpSeed":…,
//   "hotpCounter":…,"knownHostsFile":…,"identityFile":…,"cwd":…}'
//   bun run --cwd apps/server vitest run <this file>
// `identityFile` is any key file: it only boots the fixture owner; the target itself names none.
interface KbdTarget {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly hotpSeed: string;
  readonly hotpCounter: number;
  readonly knownHostsFile: string;
  readonly identityFile: string;
  readonly cwd: string;
}

const raw = process.env.BIGBUD_TEST_KBD_TARGET;
const live = raw === undefined ? undefined : (JSON.parse(raw) as KbdTarget);

/** The pam_oath prompt; any other prompt is the password. */
const isCode = (prompt: string) => /one-time password/iu.test(prompt);

/** RFC 4226 HOTP, six digits. */
function hotp(seedHex: string, counter: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", Buffer.from(seedHex, "hex")).update(message).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const value = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(value).padStart(6, "0");
}

const code = (promise: Promise<unknown>) =>
  promise.then(
    () => "ok",
    (error: { readonly code?: string; readonly authMode?: string }) =>
      error.authMode ? `prompt:${error.authMode}` : (error.code ?? String(error)),
  );

/** Answers every relayed prompt from `answers` (by prompt text) and returns the prompts seen. */
async function login(
  bound: SshOwnerClientBoundTarget,
  targetId: string,
  answers: (prompt: string) => string,
) {
  const seen: { round: number; prompt: string; echo: boolean; attempts: number }[] = [];
  let step = await stepKeyboardInteractiveLogin(bound, {
    executionTargetId: targetId,
    action: "begin",
  });
  while (step.status === "prompt") {
    const { round, prompt, echo, attemptsRemaining } = step.prompt;
    seen.push({ round, prompt, echo, attempts: attemptsRemaining });
    step = await stepKeyboardInteractiveLogin(bound, {
      executionTargetId: targetId,
      action: "answer",
      round,
      answer: answers(prompt),
    });
  }
  return { seen, step };
}

/** No answer may appear on the argv of the owner or any `ssh` it runs. */
function expectNotOnArgv(...secrets: string[]) {
  const listing = execFileSync("/bin/ps", ["-axww", "-o", "args="], { encoding: "utf8" })
    .split("\n")
    .filter((line) => /bigbud-ssh-owner|(^|\/)ssh /u.test(line));
  expect(listing.some((line) => line.includes("ControlMaster=yes"))).toBe(true);
  for (const secret of secrets)
    expect(listing.filter((line) => line.split(/\s+/u).includes(secret))).toEqual([]);
}

it.skipIf(live === undefined || process.platform === "win32")(
  "relays a password and a one-time-code prompt, rejects a wrong code and caches nothing",
  async () => {
    const target = live!;
    const targetId = `ssh:${new URLSearchParams({ host: target.host, port: String(target.port), user: target.user, transport: "direct-ssh", auth: "password" })}`;
    await withProductionV2Owner(
      {
        host: target.host,
        port: target.port,
        user: target.user,
        identityFile: target.identityFile,
        knownHostsFile: target.knownHostsFile,
        cwd: target.cwd,
        remoteBinary: "/unused",
      },
      1,
      async ({ handle }) => {
        const bound = handle.target(
          {
            targetId,
            kind: "structured",
            host: target.host,
            port: target.port,
            user: target.user,
            authMode: "password",
            identityFile: "",
            knownHostsFile: target.knownHostsFile,
          },
          { signal: undefined },
        );
        const trust = await bound.inspectTrust();
        if (trust.state === "approvalRequired") await bound.approveTrust(trust.challenge);
        expect(await bound.inspectCredential()).toMatchObject({
          credential: "password",
          unlocked: false,
          attemptsRemaining: 3,
        });
        // Non-picker lanes answer the typed in-app prompt before any SSH process starts.
        const readiness = () =>
          bound.probeSshOwnerWorkspaceReadiness({
            executionTargetId: targetId,
            workspaceRoot: target.cwd,
          });
        expect(await code(readiness())).toBe("prompt:password");

        const right = hotp(target.hotpSeed, target.hotpCounter);
        const wrong = String((Number(right) + 500_000) % 1_000_000).padStart(6, "0");
        const refused = await code(
          login(bound, targetId, (p) => (isCode(p) ? wrong : target.password)),
        );
        expect(refused).toBe("credentialRejected");
        expect((await bound.inspectCredential()).attemptsRemaining).toBe(2);

        const { seen, step } = await login(bound, targetId, (p) =>
          isCode(p) ? right : target.password,
        );
        expect(step).toEqual({ status: "unlocked", message: "SSH login accepted." });
        expect(seen.map((prompt) => prompt.round)).toEqual([1, 2]);
        expect(seen[0]!.prompt).toMatch(/Password:/u);
        expect(isCode(seen[1]!.prompt)).toBe(true);
        expect(seen.every((prompt) => prompt.echo === false && prompt.attempts === 2)).toBe(true);
        expect(await bound.inspectCredential()).toMatchObject({
          unlocked: true,
          attemptsRemaining: 3,
        });
        expectNotOnArgv(target.password, right);

        // Leases ride the unlocked master.
        const listed = await bound.listRemoteFolders({
          executionTargetId: targetId,
          path: target.cwd,
        });
        expect(listed.path).toBe(target.cwd);
        expect(await readiness()).toMatchObject({ os: expect.stringMatching(/linux/iu) });

        // Nothing is cached: once locked, the target prompts again and a new login is needed.
        expect(await bound.lockCredential()).toMatchObject({ unlocked: false });
        expect(await code(readiness())).toBe("prompt:password");
        const again = await stepKeyboardInteractiveLogin(bound, {
          executionTargetId: targetId,
          action: "begin",
        });
        expect(again).toMatchObject({ status: "prompt", prompt: { round: 1 } });
        expect(
          await stepKeyboardInteractiveLogin(bound, {
            executionTargetId: targetId,
            action: "cancel",
          }),
        ).toEqual({ status: "cancelled" });
        expect((await bound.inspectCredential()).unlocked).toBe(false);
      },
    );
  },
  180_000,
);
