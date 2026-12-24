import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { workspaceProposals } from "./WorkspaceProposal.ts";
import type { TaskRef } from "./WorkspaceTaskAccess.types.ts";
import { response, unavailable } from "./WorkspaceReplay.ts";
import { verificationParserSupported } from "./WorkspaceNativeSandbox.ts";

// A fixed parser, never an evaluator. Only bytes from an authorized read or its
// version-matched preview go to stdin. No project cwd, filenames, plugin lookup,
// package resolution, module evaluation, diagnostic text or inherited environment.
// The only linker is a closed two-entry map with no filesystem callbacks.
const parseModule = `
if (!process.permission || ['fs.read','fs.write','child','worker','addons'].some(name=>process.permission.has(name))) process.exit(3);
const { SourceTextModule }=require('node:vm');
const { stripTypeScriptTypes }=require('node:module');
let source='';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk=>{source+=chunk});
process.stdin.on('end',async()=>{
  try {
    if(process.argv[1]==='typescript') source=stripTypeScriptTypes(source);
    if(process.argv[1]==='link'){
      const [entry,dependency]=JSON.parse(source);
      const parse=([name,text])=>new SourceTextModule(name.endsWith('.ts')?stripTypeScriptTypes(text):text,{identifier:name});
      const main=parse(entry),other=parse(dependency);
      if(!main.dependencySpecifiers.includes('./'+dependency[0])) throw new Error('not a direct dependency');
      await main.link(specifier=>{
        if(specifier==='./'+dependency[0])return other;
        if(specifier==='./'+entry[0])return main;
        throw new Error('unapproved dependency');
      });
    }else new SourceTextModule(source);
    process.exitCode=0;
  } catch(error) {
    process.exitCode=error instanceof SyntaxError || error.code==='ERR_INVALID_TYPESCRIPT_SYNTAX'? 2 : 3;
  }
});`;
let running = 0;
export const checks = ["bytes", "lines", "json", "javascript", "typescript"];
const link = /^(?:proposal:)?link:([a-zA-Z0-9_-]{1,128})$/u;
export const supportedCheck = (name: string) =>
  checks.includes(name.replace(/^proposal:/u, "")) || link.test(name);
async function syntax(kind: string, bytes: Uint8Array, signal: AbortSignal) {
  if (!verificationParserSupported() || signal.aborted || running >= 2) return;
  running++;
  try {
    return await new Promise<boolean | undefined>((resolve) => {
      const child = spawn(
        process.execPath,
        [
          "--permission",
          "--no-addons",
          "--no-warnings",
          "--no-global-search-paths",
          "--experimental-vm-modules",
          "--disallow-code-generation-from-strings",
          "--max-old-space-size=64",
          "-e",
          parseModule,
          kind,
        ],
        {
          cwd: "/",
          env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {},
          stdio: ["pipe", "ignore", "ignore"],
          shell: false,
          timeout: 3000,
          killSignal: "SIGKILL",
        },
      );
      const abort = () => child.kill("SIGKILL");
      let failed = false;
      child.once("error", () => {
        failed = true;
      });
      child.stdin.once("error", () => {
        failed = true;
      });
      child.once("close", (code) => {
        signal.removeEventListener("abort", abort);
        resolve(failed || signal.aborted || (code !== 0 && code !== 2) ? undefined : code === 0);
      });
      signal.addEventListener("abort", abort, { once: true });
      child.stdin.end(bytes);
    });
  } catch {
    return undefined;
  } finally {
    running--;
  }
}

export async function verifyWorkspaceFile(input: {
  access: { readonly inspect: object };
  task: TaskRef;
  destinationId: string;
  check: string;
  fileName?: string;
  dependency?: (
    id: string,
  ) => Promise<
    | { name: string; version: string; bytes: Uint8Array; authorize: () => Promise<unknown> }
    | undefined
  >;
  signal: AbortSignal;
  read: { version: string; bytes: Uint8Array };
  authorize: () => Promise<unknown>;
}) {
  const { access, task, destinationId, check, signal, read } = input;
  if (signal.aborted || !supportedCheck(check)) return unavailable();
  const preview = () =>
    workspaceProposals(access, task).find((p) => p.destinationId === destinationId);
  const proposed = check.startsWith("proposal:");
  const held = proposed ? preview() : undefined;
  if (proposed && (!held || held.version !== read.version))
    return response(false, { status: "proposal-unavailable", originalModified: false });
  const bytes = held ? Buffer.from(held.replacement) : read.bytes;
  const kind = check.replace(/^proposal:/u, "");
  const result = {
    status: "succeeded",
    subject: proposed ? "proposal" : "file",
    version: read.version,
    ...(held ? { proposalDigest: createHash("sha256").update(bytes).digest("hex") } : {}),
  };
  if (kind === "bytes")
    return response(true, {
      ...(held ? result : { status: "succeeded" }),
      bytes: bytes.byteLength,
    });
  if (kind === "lines")
    return response(true, {
      ...result,
      newlines: bytes.reduce((count, b) => count + Number(b === 10), 0),
    });
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return response(false, { status: "failed", reason: "invalid-utf8" });
  }
  if (kind === "json") {
    try {
      JSON.parse(text);
      return response(true, { ...result, validJson: true });
    } catch {
      return response(true, { ...result, validJson: false });
    }
  }
  const dependencyId = link.exec(check)?.[1];
  if (dependencyId) {
    const allowed = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,247}\.(?:js|mjs|ts)$/u;
    if (!input.fileName || !allowed.test(input.fileName) || !input.dependency) return unavailable();
    const other = await input.dependency(dependencyId);
    if (!other || other.name === input.fileName || !allowed.test(other.name) || signal.aborted)
      return unavailable();
    let imported: string;
    try {
      imported = new TextDecoder("utf-8", { fatal: true }).decode(other.bytes);
    } catch {
      return response(false, { status: "failed", reason: "invalid-utf8" });
    }
    const pair = Buffer.from(
      JSON.stringify([
        [input.fileName, text],
        [other.name, imported],
      ]),
    );
    if (pair.length > 1048576) return unavailable();
    const valid = await syntax("link", pair, signal);
    await other.authorize();
    await input.authorize();
    if (valid === undefined || signal.aborted || (held && preview() !== held)) return unavailable();
    return response(true, {
      ...result,
      dependencyId,
      dependencyVersion: other.version,
      staticLink: true,
      valid,
      executed: false,
    });
  }
  const valid = await syntax(kind, bytes, signal);
  await input.authorize();
  if (signal.aborted || (held && preview() !== held)) return unavailable();
  return valid === undefined
    ? response(false, {
        status: "unavailable",
        message: "The bounded syntax parser could not verify this input. No code ran.",
      })
    : response(true, { ...result, syntax: kind, valid, executed: false });
}
