/**
 * Antigravity (`agy acp`) live qualification — plan Phase 0.
 *
 *   bun apps/server/scripts/antigravityQualification/main.ts [--billable] [--out <file>] [--keep]
 *
 * Works only in throwaway profiles under AGY_QUAL_ROOT (default /tmp/agy-qual).
 * `--only a,b` runs only the named steps (`billablePrompt` runs step 7 alone).
 * Never reads credentials and never writes into ~/.gemini. Without --billable no
 * prompt is sent. Evidence is written as JSON (default <root>/evidence.json).
 */
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureDir, makeProfile, ROOT } from "./env.ts";
import { stepIsolation, userConversationList } from "./isolation.ts";
import { stepBillable, stepPrompt } from "./steps.billable.ts";
import {
  workDir,
  type Evidence,
  stepCli,
  stepCost,
  stepProcessModel,
  stepSignedIn,
  stepSignedOut,
  stepSkills,
} from "./steps.free.ts";

const argv = process.argv.slice(2);
const billable = argv.includes("--billable");
const keep = argv.includes("--keep");
const onlyIndex = argv.indexOf("--only");
const only = onlyIndex >= 0 ? new Set((argv[onlyIndex + 1] ?? "").split(",")) : undefined;
const outIndex = argv.indexOf("--out");
const outFile =
  outIndex >= 0 && argv[outIndex + 1] ? argv[outIndex + 1]! : join(ROOT, "evidence.json");

async function timed(name: string, evidence: Evidence, fn: () => Promise<unknown> | unknown) {
  if (only && !only.has(name)) return;
  const started = performance.now();
  process.stderr.write(`[qual] ${name}…\n`);
  try {
    evidence[name] = await fn();
  } catch (error) {
    evidence[name] = { error: String(error) };
  }
  process.stderr.write(`[qual] ${name} done in ${Math.round(performance.now() - started)}ms\n`);
}

async function main() {
  ensureDir(ROOT);
  const evidence: Evidence = { startedAt: new Date().toISOString(), billable };
  const conversationsBefore = userConversationList();
  await timed("cli", evidence, stepCli);
  await timed("signedIn", evidence, async () => {
    const { evidence: signedIn, client } = await stepSignedIn();
    await client.kill();
    return signedIn;
  });
  await timed("signedOut", evidence, stepSignedOut);
  await timed("processModel", evidence, stepProcessModel);
  await timed("cost", evidence, stepCost);
  await timed("skills", evidence, stepSkills);
  await timed("isolation", evidence, stepIsolation);
  if (billable) await timed("billable", evidence, stepBillable);
  // Step 7 alone (one prompt), for re-checking questions, eager MCP and the file-write permission.
  if (billable && only?.has("billablePrompt"))
    await timed("billablePrompt", evidence, () =>
      stepPrompt(makeProfile("billable"), workDir("billable")),
    );
  const conversationsAfter = userConversationList();
  evidence.userConversationList = {
    exitBefore: conversationsBefore.exit,
    exitAfter: conversationsAfter.exit,
    unchanged: conversationsBefore.text === conversationsAfter.text,
    savedCountLine: conversationsAfter.text.split("\n")[0],
  };
  evidence.finishedAt = new Date().toISOString();
  writeFileSync(outFile, `${JSON.stringify(evidence, null, 2)}\n`);
  process.stderr.write(`[qual] evidence written to ${outFile}\n`);
  if (!keep && !outFile.startsWith(ROOT)) rmSync(ROOT, { recursive: true, force: true });
}

await main();
