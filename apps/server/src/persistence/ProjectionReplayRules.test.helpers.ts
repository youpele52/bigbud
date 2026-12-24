/**
 * Test-only scans behind `ProjectionReplayRules.test.ts`. They find changes that can make
 * live projection rows differ from a replay, so someone decides about `PROJECTION_REPLAY_VERSION`.
 *
 * @module ProjectionReplayRules.test.helpers
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { PROJECTION_BASELINE_TABLES } from "./ProjectionBaselineSchema.ts";

const SOURCE_ROOT = resolve(import.meta.dirname, "..");

const TABLES = PROJECTION_BASELINE_TABLES.join("|");
const DML = `(?:INSERT(?:\\s+OR\\s+\\w+)?\\s+INTO|REPLACE\\s+INTO|UPDATE(?:\\s+OR\\s+\\w+)?|DELETE\\s+FROM)`;
const target = `\\s+["\`]?(?:${TABLES})["\`]?(?![\\w])`;
const SQL_WRITE = new RegExp(DML + target, "i");
/** Any mention counts: a rebuild loop or helper gets the table name as a value, not in the SQL. */
const TABLE_MENTION = new RegExp(`\\b(?:${TABLES}|PROJECTION_BASELINE_TABLES)\\b`);

/** Mutating methods only the repositories that own baseline tables have. */
const REPOSITORY_WRITE =
  /\.\s*(?:deleteById|deleteByThreadId|deleteByProjectId|deleteByRequestId|touchLastUsedAt|touchActivity|setRecovery|setOrganization|failTurnStart|upsertByTurnId|replacePendingTurnStart|deletePendingTurnStartByThreadId|clearCheckpointTurnConflict|retireUsageTurns|upsertUsageContribution|deleteUsageByThreadId)\(/;
/** `upsert` is common, so it counts in files that name one of those repositories. */
const OWNING_REPOSITORY =
  /\bProjection(?:Project|Turn|Thread(?:Activity|Message|ProposedPlan|Session|Task)?|Pending(?:Approval|UserInput))s?Repository/;
const UPSERT = /\.\s*upsert\(/;

export const writesBaselineTable = (source: string) => SQL_WRITE.test(source);
export const mentionsBaselineTable = (source: string) => TABLE_MENTION.test(source);
export const callsProjectionWrite = (source: string) =>
  REPOSITORY_WRITE.test(source) || (OWNING_REPOSITORY.test(source) && UPSERT.test(source));

const isProductionSource = (path: string) =>
  path.endsWith(".ts") && !/\.test\.|\.test-|fixture|\.testParentThreads\./i.test(path);

export const productionSources = (): ReadonlyArray<string> =>
  readdirSync(SOURCE_ROOT, { recursive: true, encoding: "utf8" })
    .filter(isProductionSource)
    .toSorted();

export const readSource = (path: string) => readFileSync(join(SOURCE_ROOT, path), "utf8");

const PROJECTOR_FILE = /^orchestration\/Layers\/ProjectionPipeline\.projectors?\./;
const PERSISTENCE_FILE =
  /^persistence\/Layers\/Projection(?:Projects|Thread(?:Activities|Messages|ProposedPlans|Sessions|Tasks|s)|Turns|Pending\w+|Usage\w+)\./;
/** Carry no projection rule: error mapping, service tags, and the workspace deletion guard. */
const NOT_A_RULE = /^persistence\/(?:Errors\.ts|Services\/)/;

const localRuntimeImports = (path: string): ReadonlyArray<string> =>
  [...readSource(path).matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+"(\.[^"]+)";/gm)]
    .map((match) => relative(SOURCE_ROOT, resolve(SOURCE_ROOT, dirname(path), match[1]!)))
    .map((file) => (existsSync(join(SOURCE_ROOT, file)) ? file : `${file}.ts`))
    .filter((file) => !NOT_A_RULE.test(file) && !file.startsWith(".."));

/** A migration's own source plus the un-numbered helpers next to it that it imports. */
export const migrationSource = (path: string): string =>
  [path, ...localRuntimeImports(path).filter((file) => /Migrations\/\D[^/]*$/.test(file))]
    .map(readSource)
    .join("\n");

/** Projectors, the repositories they write through, and what either imports directly. */
export const replayRuleFiles = (): ReadonlyArray<string> => {
  const rules = productionSources().filter(
    (path) => PROJECTOR_FILE.test(path) || PERSISTENCE_FILE.test(path),
  );
  return [...new Set([...rules, ...rules.flatMap(localRuntimeImports)])].toSorted();
};

export const fingerprint = (source: string) =>
  createHash("sha256").update(source).digest("hex").slice(0, 16);

export const changedRuleFiles = (
  recorded: Readonly<Record<string, string>>,
  current: Readonly<Record<string, string>>,
): ReadonlyArray<string> =>
  [...new Set([...Object.keys(recorded), ...Object.keys(current)])]
    .filter((path) => recorded[path] !== current[path])
    .toSorted();
