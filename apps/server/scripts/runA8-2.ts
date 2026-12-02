import { spawnSync } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import * as YAML from "yaml";

import { withProductionV2Owner } from "../src/provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import { validateTargetDescriptor } from "../src/ssh/sshOwnerClient.codec.target.ts";

interface A8Target {
  readonly name: string;
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly authMode: "key" | "password";
  readonly identityFile: string;
  readonly knownHostsFile: string;
  readonly cwd: string;
  readonly remoteBinary: string;
}

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(appRoot, "../..");
const defaultConfig = resolve(appRoot, ".a8-2-targets.local.yaml");
const entryCheckTest = "src/ws/transfer.directSsh.createPatch.native.test.ts";
const transferTests = [
  "src/transfer/directSsh/transfer.directSsh.native.test.ts",
  "src/transfer/directSsh/transfer.directSsh.native.execution.test.ts",
];
delete process.env.BIGBUD_TEST_C06_PASSPHRASE;
delete process.env.BIGBUD_TEST_C06_PASSWORD;

function help(): void {
  process.stdout.write(
    "Run A8-2 against Debian 13 and Alpine/BusyBox using apps/server/.a8-2-targets.local.yaml.\n" +
      "Usage: bun run --cwd apps/server scripts/runA8-2.ts [--config FILE] [--only debian13|alpineBusyBox] [--suite entry|transfer]\n" +
      "The owner is probed first; required passwords/passphrases get a hidden prompt. Secrets are never stored in YAML.\n",
  );
}

function parseArgs(args: ReadonlyArray<string>): {
  config: string;
  only?: string;
  suite: "entry" | "transfer";
} {
  let config = defaultConfig;
  let only: string | undefined;
  let suite: "entry" | "transfer" = "entry";
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") {
      help();
      process.exit(0);
    }
    if (arg === "--config" && args[index + 1]) {
      config = resolve(args[++index]!);
      continue;
    }
    if (arg === "--only" && args[index + 1]) {
      only = args[++index]!;
      continue;
    }
    if (arg === "--suite" && args[index + 1]) {
      const value = args[++index]!;
      if (value !== "entry" && value !== "transfer") throw new Error(`Unknown suite: ${value}`);
      suite = value;
      continue;
    }
    throw new Error(`Unknown or incomplete argument: ${arg ?? "<empty>"}`);
  }
  return { config, suite, ...(only ? { only } : {}) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTarget(name: string, value: unknown): A8Target {
  if (!isRecord(value)) throw new Error(`Target ${name} must be a YAML mapping.`);
  const {
    host,
    port,
    user,
    authMode: rawAuthMode,
    identityFile,
    knownHostsFile,
    cwd,
    remoteBinary,
  } = value;
  const authMode = rawAuthMode ?? "key";
  const normalizedIdentityFile = identityFile ?? (authMode === "password" ? "" : undefined);
  if (
    typeof host !== "string" ||
    typeof port !== "number" ||
    typeof user !== "string" ||
    (authMode !== "key" && authMode !== "password") ||
    typeof normalizedIdentityFile !== "string" ||
    typeof knownHostsFile !== "string" ||
    typeof cwd !== "string" ||
    (remoteBinary !== undefined && typeof remoteBinary !== "string")
  ) {
    throw new Error(
      `Target ${name} is missing a required descriptor field or has invalid authMode.`,
    );
  }
  if (
    (authMode === "key" && !isAbsolute(normalizedIdentityFile)) ||
    (authMode === "password" && normalizedIdentityFile !== "") ||
    !isAbsolute(knownHostsFile)
  ) {
    throw new Error(
      `Target ${name} needs an absolute local knownHostsFile and either an absolute key identityFile or empty password identityFile.`,
    );
  }
  if (!cwd.startsWith("/") || !(remoteBinary ?? "/unused").startsWith("/")) {
    throw new Error(`Target ${name} needs absolute remote cwd and remoteBinary paths.`);
  }
  const target: A8Target = {
    name,
    host,
    port,
    user,
    authMode,
    identityFile: normalizedIdentityFile,
    knownHostsFile,
    cwd,
    remoteBinary: remoteBinary ?? "/unused",
  };
  try {
    validateTargetDescriptor({
      targetId: `ssh:${new URLSearchParams({
        host,
        port: String(port),
        user,
        transport: "direct-ssh",
        ...(authMode === "password" ? { auth: "password" } : {}),
      })}`,
      kind: "structured",
      host,
      port,
      user,
      authMode,
      identityFile: normalizedIdentityFile,
      knownHostsFile,
    });
  } catch {
    throw new Error(
      `Target ${name} has invalid host, port, user, authMode, identityFile, or knownHostsFile fields.`,
    );
  }
  return target;
}

async function readTargets(configPath: string, only?: string): Promise<ReadonlyArray<A8Target>> {
  await access(configPath);
  const document: unknown = YAML.parse(await readFile(configPath, "utf8"));
  if (!isRecord(document))
    throw new Error("A8-2 YAML config must contain targets.debian13 and targets.alpineBusyBox.");
  const targetEntries = document.targets;
  if (!isRecord(targetEntries))
    throw new Error("A8-2 YAML config must contain targets.debian13 and targets.alpineBusyBox.");
  const names = only ? [only] : ["debian13", "alpineBusyBox"];
  if (names.some((name) => name !== "debian13" && name !== "alpineBusyBox")) {
    throw new Error(`Unknown A8-2 target selection: ${only}`);
  }
  return names.map((name) => parseTarget(name, targetEntries[name]));
}

type RequiredCredential = "password" | "keyPassphrase";

async function targetRequiredCredential(target: A8Target): Promise<RequiredCredential | undefined> {
  return withProductionV2Owner(target, 1, async ({ handle, targets }) => {
    const first = targets[0];
    if (!first) throw new Error(`Could not prepare target ${target.name}.`);
    const state = await handle.target(first.descriptor, { signal: undefined }).inspectCredential();
    if (state.unlocked) return undefined;
    if (state.credential === "password") return "password";
    if (state.credential === "keyPassphrase") return "keyPassphrase";
    return undefined;
  });
}

function readSecret(prompt: string): Promise<Buffer> {
  const input = process.stdin;
  if (!input.isTTY || typeof input.setRawMode !== "function") {
    return Promise.reject(
      new Error("Credential input requires an interactive TTY; do not put secrets in YAML."),
    );
  }
  process.stderr.write(prompt);
  input.setRawMode(true);
  input.resume();
  return new Promise((resolveSecret, rejectSecret) => {
    const bytes: number[] = [];
    let finished = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      process.stderr.write("\n");
      if (error) rejectSecret(error);
      else resolveSecret(Buffer.from(bytes));
    };
    const onData = (chunk: Buffer | string) => {
      for (const byte of Buffer.from(chunk)) {
        if (byte === 3) return finish(new Error("Passphrase entry cancelled."));
        if (byte === 10 || byte === 13) return finish();
        if (byte === 8 || byte === 127) {
          if (bytes.length > 0) {
            bytes.pop();
            while (bytes.length > 0 && (bytes.at(-1)! & 0xc0) === 0x80) bytes.pop();
          }
          continue;
        }
        if (byte >= 0x20 && byte !== 0x7f) bytes.push(byte);
      }
    };
    input.on("data", onData);
  });
}

async function runTarget(target: A8Target, suite: "entry" | "transfer"): Promise<boolean> {
  process.stdout.write(
    `\n${suite === "entry" ? "A8-2 entry check" : "M4 direct SSH transfer suite"}: ${target.name}\n`,
  );
  const requiredCredential = await targetRequiredCredential(target);
  const secret = requiredCredential
    ? await readSecret(
        `${requiredCredential === "password" ? "SSH password" : "SSH key passphrase"} for ${target.name}: `,
      )
    : Buffer.alloc(0);
  if (!requiredCredential) {
    process.stdout.write("Credential preflight: no password or passphrase is needed.\n");
  }
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    BIGBUD_TEST_C06_EXTERNAL_TARGET: JSON.stringify({
      host: target.host,
      port: target.port,
      user: target.user,
      authMode: target.authMode,
      identityFile: target.identityFile,
      knownHostsFile: target.knownHostsFile,
      cwd: target.cwd,
      remoteBinary: target.remoteBinary,
    }),
  };
  if (suite === "transfer") childEnv.BIGBUD_TEST_DIRECT_SSH_TRANSFER = "1";
  if (secret.byteLength > 0) {
    childEnv[
      requiredCredential === "password" ? "BIGBUD_TEST_C06_PASSWORD" : "BIGBUD_TEST_C06_PASSPHRASE"
    ] = secret.toString("utf8");
  }
  const result = spawnSync(
    process.execPath,
    [
      "run",
      "--cwd",
      appRoot,
      "vitest",
      "run",
      ...(suite === "entry" ? [entryCheckTest] : transferTests),
    ],
    { cwd: repoRoot, env: childEnv, stdio: "inherit" },
  );
  delete childEnv.BIGBUD_TEST_C06_EXTERNAL_TARGET;
  delete childEnv.BIGBUD_TEST_C06_PASSPHRASE;
  delete childEnv.BIGBUD_TEST_C06_PASSWORD;
  secret.fill(0);
  if (result.error) throw result.error;
  return result.status === 0;
}

async function main(): Promise<void> {
  const { config, only, suite } = parseArgs(process.argv.slice(2));
  const selected = await readTargets(config, only);
  let passed = true;
  for (const target of selected) passed = (await runTarget(target, suite)) && passed;
  process.exitCode = passed ? 0 : 1;
}

await main();
