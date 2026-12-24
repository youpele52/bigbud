import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import Path from "node:path";
import { promisify } from "node:util";

import { expect, it } from "vitest";

/** Some dependencies (vscode-jsonrpc 10) do not export `./package.json`; walk up from the entry. */
function packageRoot(entry: string, name: string): string {
  for (let dir = Path.dirname(entry); dir !== Path.dirname(dir); dir = Path.dirname(dir)) {
    try {
      if (JSON.parse(readFileSync(Path.join(dir, "package.json"), "utf8")).name === name)
        return dir;
    } catch {
      /* Keep walking up. */
    }
  }
  throw new Error(`Cannot locate the ${name} package root`);
}

/**
 * Imports the lightweight SDK v2 without either native runtime or koffi, and drives it over an
 * explicit spawned-stdio connection to a fake runtime that reports `protocolVersion`.
 */
async function runSmoke(protocolVersion: number): Promise<string> {
  const root = await mkdtemp(Path.join(tmpdir(), "bigbud-copilot-sdk-"));
  try {
    const require = createRequire(import.meta.url);
    const sdkRoot = Path.resolve(Path.dirname(require.resolve("@microsoft/copilot-sdk")), "../..");
    const isolated = Path.join(root, "node_modules", "@microsoft", "copilot-sdk");
    await mkdir(isolated, { recursive: true });
    await cp(Path.join(sdkRoot, "dist"), Path.join(isolated, "dist"), { recursive: true });
    await cp(Path.join(sdkRoot, "package.json"), Path.join(isolated, "package.json"));
    const sdkRequire = createRequire(Path.join(sdkRoot, "package.json"));
    for (const dependency of ["vscode-jsonrpc", "zod", "lossless-json"]) {
      await symlink(
        packageRoot(sdkRequire.resolve(dependency), dependency),
        Path.join(root, "node_modules", dependency),
      );
    }
    expect(await readdir(Path.join(root, "node_modules", "@microsoft"))).toEqual(["copilot-sdk"]);
    const fake = Path.join(root, "fake-runtime.js");
    await writeFile(Path.join(root, "package.json"), '{"type":"module"}');
    await writeFile(
      fake,
      `
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from "vscode-jsonrpc/node";
const connection = createMessageConnection(new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout));
connection.onRequest(() => ({ protocolVersion: ${protocolVersion}, version: "fixture", message: "stdio works" }));
process.stdin.on("end", () => process.exit(0));
connection.listen();
`,
    );
    const smoke = Path.join(root, "smoke.mjs");
    await writeFile(
      smoke,
      `
import { CopilotClient, RuntimeConnection } from "@microsoft/copilot-sdk";
const client = new CopilotClient({
  mode: "coding-agent",
  runtime: RuntimeConnection.forSpawnedStdio({ path: ${JSON.stringify(fake)} }),
});
try {
  await client.start();
  const result = await client.ping("smoke");
  if (result.message !== "stdio works") throw new Error("External stdio ping failed");
  console.log("external-stdio-ok");
} catch (error) {
  console.log("start-failed:" + (error instanceof Error ? error.message : String(error)));
} finally {
  await client.forceStop();
}
`,
    );
    const { stdout } = await promisify(execFile)(process.execPath, [smoke], {
      cwd: root,
      timeout: 15_000,
      env: {
        ...process.env,
        NODE_PATH: "",
        COPILOT_CLI_PATH: "",
        COPILOT_SDK_DEFAULT_CONNECTION: "",
      },
    });
    return stdout;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("starts SDK v2 over explicit spawned stdio against a protocol 4 runtime", async () => {
  expect(await runSmoke(4)).toContain("external-stdio-ok");
});

it("rejects a protocol 3 runtime with the SDK's protocol mismatch", async () => {
  const stdout = await runSmoke(3);
  expect(stdout).not.toContain("external-stdio-ok");
  expect(stdout).toContain("SDK protocol version mismatch");
});
