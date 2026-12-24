import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { expect, it, vi } from "vitest";
import type { WorkspaceTurnValue } from "../../../workspace-access/WorkspaceTurn.ts";
import { completionsFixture } from "../Copilot/Adapter.destination.fixture.ts";
import {
  privatePiArgs,
  privatePiEnv,
  resolvePrivatePiNode,
  spawnPrivatePi,
} from "./Adapter.destination.sandbox.ts";
import { privatePiTurn, qualifyPi } from "./Adapter.destination.turn.ts";

// Opt-in: spawns the staged SDK under sandbox-exec against a loopback fixture.
const enabled =
  process.env.BIGBUD_TEST_PRIVATE_PI === "1" &&
  process.platform === "darwin" &&
  process.arch === "arm64";
const threadId = ThreadId.make("private-pi");
const modelId = "fixture-model";

async function fixtureRoot() {
  const root = await realpath(await mkdtemp("/private/tmp/bb-pi-test-"));
  const project = join(root, "project");
  await mkdir(project);
  await writeFile(join(project, "AGENTS.md"), "untrusted-project-marker");
  await writeFile(join(root, "sibling-secret"), "sibling-secret-marker");
  return { root, project };
}

it("refuses non-loopback, credentialed and path-bearing endpoints before spawning", async () => {
  const signal = new AbortController().signal;
  for (const endpoint of [
    "http://outside.invalid:4123",
    "http://user@127.0.0.1:4123",
    "http://127.0.0.1:4123/v1",
    "http://127.1:4123",
    "http://localhost:4123",
  ]) {
    await expect(spawnPrivatePi("/missing", endpoint, signal)).rejects.toThrow(/Unqualified/);
  }
});

it.runIf(enabled)("boots the pinned SDK with only destination tools and no builtins", async () => {
  const { root, project } = await fixtureRoot();
  try {
    const signal = new AbortController().signal;
    await expect(
      qualifyPi({ project, endpoint: "http://127.0.0.1:47231", modelId }, signal),
    ).resolves.toBe("");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.runIf(enabled)(
  "the exact private profile denies reads, writes, exec and other ports",
  async () => {
    const { root, project } = await fixtureRoot();
    const sdk = await mkdtemp("/private/tmp/bb-pi-probe-");
    const state = join(sdk, "state");
    try {
      await mkdir(state);
      const { binary, libs } = await resolvePrivatePiNode(project, "http://127.0.0.1:47232");
      const probe = join(sdk, "probe.mjs");
      await writeFile(
        probe,
        `import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { connect } from "node:net";
const out = {};
const tryIt = (key, fn) => { try { fn(); out[key] = "allowed"; } catch (e) { out[key] = e.code ?? String(e); } };
tryIt("sibling", () => readFileSync(${JSON.stringify(join(root, "sibling-secret"))}));
tryIt("project", () => readFileSync(${JSON.stringify(join(project, "AGENTS.md"))}));
tryIt("home", () => readdirSync(${JSON.stringify(homedir())}));
tryIt("etcHosts", () => readFileSync("/etc/hosts"));
tryIt("sdkWrite", () => writeFileSync(${JSON.stringify(join(sdk, "x"))}, "x"));
tryIt("stateWrite", () => writeFileSync(${JSON.stringify(join(state, "x"))}, "x"));
const r = spawnSync("/bin/sh", ["-c", "true"]);
out.exec = r.error?.code ?? r.status;
const s = connect(47233, "127.0.0.1");
s.on("connect", () => { out.port = "allowed"; done(); });
s.on("error", (e) => { out.port = e.code; done(); });
function done() { s.destroy(); process.stdout.write(JSON.stringify(out)); }
`,
      );
      const args = privatePiArgs(binary, libs, { root: sdk, state }, "47232", probe);
      const child = spawn("/usr/bin/sandbox-exec", args, {
        cwd: state,
        env: privatePiEnv(sdk, state),
      });
      let stdout = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      await once(child, "close");
      const result = JSON.parse(stdout);
      expect(result.stateWrite).toBe("allowed");
      for (const key of ["sibling", "project", "home", "etcHosts", "sdkWrite"]) {
        expect(result[key], key).toBe("EPERM");
      }
      expect(result.exec).not.toBe(0);
      expect(result.port).not.toBe("allowed");
    } finally {
      await rm(sdk, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  },
);

it.runIf(enabled)(
  "runs one private turn: binds admission before the request and dispatches one destination call",
  async () => {
    const { root, project } = await fixtureRoot();
    const bodies: string[] = [];
    const server = completionsFixture(
      modelId,
      bodies,
      (_body, n) =>
        n === 1 ? { name: "destination_read", input: { destinationId: "approved" } } : undefined,
      "Bearer offline-placeholder",
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing fixture port");
      const endpoint = `http://127.0.0.1:${address.port}`;
      const lifetime = new AbortController();
      let native: WorkspaceTurnValue["admission"]["native"];
      const admission = {
        threadId,
        sessionEpoch: 1,
        backendId: "offline",
        grantRevision: 1,
        orchestrationTurnId: "auth",
        get native() {
          return native;
        },
        signal: lifetime.signal,
        revoke: () => lifetime.abort(),
      };
      const bind = vi.fn(
        (token: WorkspaceTurnValue["admission"], pair: NonNullable<typeof native>) => {
          if (token !== admission || native || bodies.length > 0) return false;
          native = pair;
          return true;
        },
      );
      const dispatch = vi.fn(async () => ({
        success: true,
        contentItems: [{ type: "inputText" as const, text: "authorized-result" }],
      }));
      const turn = privatePiTurn(
        { project, endpoint, modelId },
        {
          threadId,
          runtime: { threadId, endpoint, bind },
          workspace: { admission, dispatch },
          prompt: "Read the single authorized fixture",
          current: () => true,
        },
      );
      await turn.started;
      expect(await turn.done).toEqual({ state: "completed", text: "done" });
      expect(bind).toHaveBeenCalledOnce();
      expect(native).toMatchObject({ nativeThreadId: expect.any(String) });
      expect(lifetime.signal.aborted).toBe(true);
      expect(dispatch).toHaveBeenCalledExactlyOnceWith(
        admission,
        expect.objectContaining({
          tool: "destination_read",
          requestId: "call_1",
          arguments: { destinationId: "approved" },
        }),
      );
      expect(bodies).toHaveLength(2);
      for (const body of bodies) {
        expect(body).not.toContain("untrusted-project-marker");
        expect(body).not.toContain("sibling-secret-marker");
        const names = JSON.parse(body).tools.map(
          (value: { function: { name: string } }) => value.function.name,
        );
        expect(names).toContain("destination_read");
        expect(names.every((name: string) => name.startsWith("destination_"))).toBe(true);
      }
      expect(bodies[1]).toContain("authorized-result");
    } finally {
      server.closeAllConnections();
      server.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
