/** Phase 0a steps: nothing here sends a prompt, so nothing is billed. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { duBytes, ensureDir, listNames, makeProfile, ROOT, spawnAgy, treeRssKb } from "./env.ts";
import { bound, handshake, REQUEST_TIMEOUT_MS, sleep, updateKinds } from "./protocol.ts";
import type { AcpClient } from "./rpc.ts";

export type Evidence = Record<string, unknown>;

function run(cmd: string[]): { exit: number | null; stdout: string; stderr: string } {
  const r = Bun.spawnSync(cmd, { timeout: REQUEST_TIMEOUT_MS });
  return { exit: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
}

export function workDir(name: string): string {
  return ensureDir(join(ROOT, "work", name));
}

/** Step 1 (A11). */
export function stepCli(): Evidence {
  const bin = process.env.AGY_BIN ?? "agy";
  return {
    which: run(["which", bin]).stdout.trim(),
    version: run([bin, "--version"]),
    acpHelpExit: run([bin, "acp", "--help"]).exit,
    acpHelpFlags: (({ stdout, stderr }) => stdout + stderr)(run([bin, "acp", "--help"]))
      .split("\n")
      .map((l) => l.trim().split(/\s+/)[0])
      .filter((f) => f?.startsWith("-")),
    os: `${process.platform} ${run(["sw_vers", "-productVersion"]).stdout.trim()}`,
    arch: process.arch,
  };
}

/** Steps 3 and 6 (A1, A3, A5, A6) plus the free half of step 15. Leaves the client running. */
export async function stepSignedIn(): Promise<{
  evidence: Evidence;
  client: AcpClient;
  sessionId?: string;
}> {
  const profile = makeProfile("main");
  const cwd = workDir("main");
  const noAuth = spawnAgy("no-auth", profile, cwd);
  const withoutAuthenticate = await handshake(noAuth, cwd, { authenticate: false });
  await noAuth.kill();

  const client = spawnAgy("main", profile, cwd);
  const hs = await handshake(client, cwd);
  const evidence: Evidence = {
    sessionNewWithoutAuthenticate: bound(withoutAuthenticate.sessionNew),
    initialize: hs.initialize,
    authenticate: hs.authenticate,
    sessionNew: hs.sessionNew,
    msToInitialize: hs.msToInitialize,
    msToSessionNew: hs.msToSessionNew,
  };
  const sessionId = hs.sessionId;
  if (!sessionId) return { evidence, client };
  const setOption = (configId: string, value: string) =>
    client.request("session/set_config_option", { sessionId, configId, value });
  evidence.configModePlan = bound(await setOption("mode", "plan"), 120);
  evidence.configModeDefault = bound(await setOption("mode", "default"), 120);
  evidence.setModePlan = await client.request("session/set_mode", { sessionId, modeId: "plan" });
  evidence.setModeDefault = await client.request("session/set_mode", {
    sessionId,
    modeId: "default",
  });
  evidence.configModeAcceptEdits = bound(await setOption("mode", "accept-edits"), 80);
  evidence.configModeAuto = bound(await setOption("mode", "auto"), 80);
  evidence.configModeYolo = bound(await setOption("mode", "yolo"), 80);
  await setOption("mode", "default");
  const models = (
    hs.sessionNew?.ok
      ? ((
          hs.sessionNew.result as {
            configOptions?: Array<{ id: string; options?: Array<{ value: string }> }>;
          }
        ).configOptions ?? [])
      : []
  ).find((o) => o.id === "model");
  const perModel: Record<string, unknown> = {};
  for (const option of models?.options ?? []) {
    perModel[option.value] = await setOption("model", option.value);
  }
  evidence.setConfigModelPerValue = perModel;
  evidence.setConfigThoughtInvalid = await setOption("thought_level", "not-a-level");
  evidence.setConfigModelUnknown = await setOption("model", "not-a-model");
  evidence.setModelLegacy = await client.request("session/set_model", {
    sessionId,
    modelId: "not-a-model",
  });
  evidence.updatesSoFar = updateKinds(client.updates(sessionId));
  evidence.configUpdates = bound(
    client
      .updates(sessionId)
      .filter((m) =>
        ["config_option_update", "current_mode_update"].includes(
          (m.params as { update?: { sessionUpdate?: string } }).update?.sessionUpdate ?? "",
        ),
      )
      .slice(0, 6),
    120,
  );
  return { evidence, client, sessionId };
}

/** Step 4 (A5, G4): a signed-out profile, plain and with a fake SSH_CONNECTION. */
export async function stepSignedOut(): Promise<Evidence> {
  const out: Evidence = {};
  for (const fakeSsh of [false, true]) {
    const name = fakeSsh ? "signed-out-ssh" : "signed-out";
    const options = { forceFileTokens: true, fakeSsh };
    const profile = makeProfile(name, options);
    const cwd = workDir(name);
    const client = spawnAgy(name, profile, cwd, options);
    const started = performance.now();
    const hs = await handshake(client, cwd);
    const exitedOnItsOwn = client.exitCode !== null;
    await client.kill();
    const bare = spawnAgy(`${name}-no-auth`, profile, cwd, options);
    const withoutAuthenticate = await handshake(bare, cwd, { authenticate: false });
    await bare.kill();
    out[name] = {
      authenticate: hs.authenticate,
      sessionNewWithoutAuthenticate: withoutAuthenticate.sessionNew,
      sessionNew: hs.sessionNew ? bound(hs.sessionNew, 200) : undefined,
      totalMs: Math.round(performance.now() - started),
      exitedOnItsOwn,
      stderrTail: client.stderrTail.join("").slice(-600),
      browserNote: "inspect manually: the script cannot see whether a browser opened",
    };
  }
  return out;
}

function descendants(rootPid: number): number[] {
  const rows = run(["ps", "-axo", "pid=,ppid="])
    .stdout.trim()
    .split("\n")
    .map((l) => l.trim().split(/\s+/).map(Number));
  const tree = new Set([rootPid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid] of rows) {
      if (pid && ppid && tree.has(ppid) && !tree.has(pid)) {
        tree.add(pid);
        grew = true;
      }
    }
  }
  tree.delete(rootPid);
  return [...tree];
}

/** Step 12 (A12, G11): two sessions on one process, then with --process-per-session. */
export async function stepProcessModel(): Promise<Evidence> {
  const out: Evidence = {};
  for (const perSession of [false, true]) {
    const label = perSession ? "processPerSession" : "sharedProcess";
    const profile = makeProfile("main");
    const cwdB = workDir(`${label}-b`);
    const cwdC = workDir(`${label}-c`);
    const client = spawnAgy(label, profile, cwdB, {
      extraArgs: perSession ? ["--process-per-session"] : [],
    });
    const hs = await handshake(client, cwdB);
    const sessionC = await client.request("session/new", { cwd: cwdC, mcpServers: [] });
    const idB = hs.sessionId;
    const idC = sessionC.ok ? (sessionC.result as { sessionId: string }).sessionId : undefined;
    await sleep(1_500);
    const childrenBefore = descendants(client.pid!);
    const probe = async (sessionId: string | undefined) =>
      sessionId
        ? await client.request(
            "session/set_config_option",
            { sessionId, configId: "mode", value: "default" },
            10_000,
          )
        : undefined;
    client.notify("session/cancel", { sessionId: idB });
    await sleep(500);
    const afterCancel = { b: (await probe(idB))?.ok, c: (await probe(idC))?.ok };
    let afterWorkerKill: unknown = "no worker processes to kill";
    if (perSession && childrenBefore.length > 0) {
      const victim = childrenBefore[childrenBefore.length - 1]!;
      run(["kill", "-9", String(victim)]);
      await sleep(1_500);
      afterWorkerKill = {
        killedPid: "last descendant",
        b: await probe(idB),
        c: await probe(idC),
        rootAlive: client.exitCode === null,
      };
    }
    out[label] = {
      sessionB: idB !== undefined,
      sessionC: sessionC.ok ? true : sessionC,
      distinctIds: idB !== idC,
      updatesPerSession: {
        b: updateKinds(client.updates(idB)),
        c: updateKinds(client.updates(idC)),
      },
      childProcessCount: childrenBefore.length,
      rss: treeRssKb(client.pid!),
      afterCancel,
      afterWorkerKill,
    };
    await client.kill();
  }
  return out;
}

/** Step 13: launch cost, first and repeat, and where the builtin unpack lands. */
export async function stepCost(): Promise<Evidence> {
  const launches: unknown[] = [];
  for (const [i, name] of ["cost-a", "cost-a", "cost-b"].entries()) {
    const profile = makeProfile(name);
    const cwd = workDir(name);
    const before = duBytes(profile);
    const client = spawnAgy(name, profile, cwd);
    const hs = await handshake(client, cwd);
    await sleep(3_000);
    launches.push({
      launch: i === 1 ? "repeat (same profile)" : i === 0 ? "first" : "first (second profile)",
      msToInitialize: hs.msToInitialize,
      msToSessionNew: hs.msToSessionNew,
      idle: treeRssKb(client.pid!),
      profileBytesBefore: before,
      profileBytesAfter: duBytes(profile),
      builtinBytes: duBytes(join(profile, "antigravity-acp", "builtin")),
    });
    await client.kill();
  }
  const realBinary = run(["realpath", run(["which", process.env.AGY_BIN ?? "agy"]).stdout.trim()]);
  return {
    launches,
    binary: realBinary.stdout.trim(),
    binaryBytes: duBytes(realBinary.stdout.trim()),
  };
}

const SKILL = (name: string) =>
  `---\nname: ${name}\ndescription: Qualification test skill ${name}. Does nothing.\n---\n\nReply "ok".\n`;

/** Step 14 (A13, G12): one skill per project root, plus a profile skills.json-referenced skill. */
export async function stepSkills(): Promise<Evidence> {
  const cwd = workDir("skills");
  const projectRoots = {
    ".gemini/skills": "qual-gemini-skill",
    ".agents/skills": "qual-agents-skill",
    ".agent/skills": "qual-agent-skill",
  };
  for (const [root, name] of Object.entries(projectRoots)) {
    mkdirSync(join(cwd, root, name), { recursive: true });
    writeFileSync(join(cwd, root, name, "SKILL.md"), SKILL(name));
  }
  const globalRoot = ensureDir(join(ROOT, "global-skills"));
  mkdirSync(join(globalRoot, "qual-global-skill"), { recursive: true });
  writeFileSync(join(globalRoot, "qual-global-skill", "SKILL.md"), SKILL("qual-global-skill"));
  const profile = makeProfile("skills");
  ensureDir(join(profile, "config"));
  const skillsJson = { entries: [{ path: globalRoot }] };
  writeFileSync(join(profile, "config", "skills.json"), `${JSON.stringify(skillsJson)}\n`);
  const emptyCwd = workDir("skills-empty");
  const client = spawnAgy("skills", profile, cwd);
  const hs = await handshake(client, cwd);
  await sleep(2_500);
  const commands = client
    .updates(hs.sessionId)
    .flatMap(
      (m) =>
        (m.params as { update?: { availableCommands?: Array<{ name: string }> } }).update
          ?.availableCommands ?? [],
    )
    .map((c) => c.name);
  const emptySession = await client.request("session/new", { cwd: emptyCwd, mcpServers: [] });
  await sleep(1_000);
  await client.kill();
  return {
    skillsJsonShape: skillsJson,
    availableCommands: [...new Set(commands)],
    projectSkillListed: Object.fromEntries(
      Object.entries(projectRoots).map(([root, name]) => [root, commands.includes(name)]),
    ),
    profileSkillListed: commands.includes("qual-global-skill"),
    workDirAfter: listNames(cwd),
    emptyWorkDirAfter: { sessionOk: emptySession.ok, names: listNames(emptyCwd) },
    profileConfigAfter: listNames(join(profile, "config"), 1),
  };
}
