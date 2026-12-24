import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import type { MaintenanceInput } from "@bigbud/contracts/server/maintenance.ts";
import * as Effect from "effect/Effect";
import { resolveCommandPath } from "../utils/commandPath.ts";
import { currentOffer, identifyTool, installationFingerprint, isFileError } from "./external.ts";
import { program, type Installation } from "./inventory.ts";
import type { Owner } from "./owner.ts";
import {
  addedToolId,
  commandFingerprint,
  isAddedTool,
  ownCommandStore,
  type OwnCommand,
} from "./ownCommand.store.ts";
import { reasonText, updatableTools } from "./tools.ts";
import { operationStore } from "./update/Operation.store.ts";
import { WorkerRefusal } from "./worker.ts";

const run = Effect.runPromise;
const MAX_TOOLS = 100;
export const ownCommandLabel = "Your command";
/** Closing the app on Windows would still end a running installer. */
export const ownCommandsSupported = (platform: NodeJS.Platform = process.platform) =>
  platform !== "win32";

const locate = (name: string | null) =>
  name && resolveCommandPath(name.startsWith("~/") ? join(homedir(), name.slice(2)) : name);

/** Adds the tools the user listed, and marks the rows their own command updates. */
export function withOwnCommands(
  rows: ReadonlyArray<Installation>,
  commands: ReadonlyArray<OwnCommand>,
  supported = ownCommandsSupported(),
): Installation[] {
  const byId = new Map(commands.map((command) => [command.id, command]));
  const own = ({ id, command, program, website }: OwnCommand) => ({
    evidence: commandFingerprint(id, command),
    details: {
      installer: ownCommandLabel,
      canSetCommand: supported,
      ownCommand: { command, program, website },
    },
  });
  const listed = rows.map((row) => {
    // Managed parts are updated by bigbud itself, and a missing tool has nothing to update.
    if (row.target || row.program.category !== "program") return row;
    const command = byId.get(row.program.id);
    if (!command) return { ...row, program: { ...row.program, canSetCommand: supported } };
    const { evidence, details } = own(command);
    return { ...row, evidence, program: { ...row.program, ...details } };
  });
  const added = commands
    .filter(({ id }) => isAddedTool(id))
    .map((command) => {
      const { evidence, details } = own(command);
      const path = locate(command.program);
      return {
        evidence,
        program: program(command.id, command.name, {
          ...details,
          path,
          status: "Uses your command",
          addedByUser: true,
        }),
      };
    });
  return [...listed, ...added];
}

/** Readies a row for its command. No release source exists, so nothing is ever "available". */
export async function checkOwnCommand(owner: Owner, row: Installation) {
  const p = row.program;
  const path = p.path ?? "";
  delete row.external;
  p.canCheck = false;
  p.canUpdate = false;
  p.canToggle = false;
  p.available = null;
  const identified = await identifyTool(owner, p.id, path).catch((error) => {
    if (error instanceof WorkerRefusal || isFileError(error)) return null;
    throw error;
  });
  const proof = identified?.proof;
  const offered = identified && proof ? await currentOffer(owner, identified) : null;
  if (!identified || !proof || !offered?.candidate || !identified.update_enabled) {
    p.status = "Check only";
    p.reason = reasonText(identified?.reason_code ?? null);
    return;
  }
  row.evidence = installationFingerprint(p.id, path, proof);
  p.installed = proof.observed_version ?? p.installed;
  p.restartsService = updatableTools.get(p.id)?.service ?? null;
  p.status = "Uses your command";
  p.reason = null;
  p.canUpdate = true;
  p.canToggle = identified.auto_install_enabled;
  row.external = {
    proof,
    candidate: offered.candidate,
    command: identified.command,
    installerLabel: identified.installer_label,
    autoInstall: identified.auto_install_enabled,
  };
}

const text = (value: string | null) => value?.trim() || null;

type Save = Extract<MaintenanceInput, { action: "saveCommand" }>;

async function refuseWhileUpdating(owner: Owner, id: string) {
  const active = await run(operationStore(owner.sql).active);
  if (active.some((operation) => operation.tool === id))
    throw new Error("This tool is being updated. Try again when it has finished.");
}

/** Saving is the approval: automatic updates follow the switch in the same form. */
export async function saveOwnCommand(owner: Owner, rows: ReadonlyArray<Installation>, input: Save) {
  if (!ownCommandsSupported()) throw new Error("Not supported on this system");
  const store = ownCommandStore(owner.sql);
  const { installationId } = input;
  const command = input.command.trim();
  let next: OwnCommand;
  if (installationId === null || isAddedTool(installationId)) {
    const all = await run(store.list);
    if (
      installationId === null ? all.length >= MAX_TOOLS : !all.some((o) => o.id === installationId)
    )
      throw new Error("Tool unavailable");
    next = {
      id: installationId ?? addedToolId(randomUUID()),
      name: input.name.trim(),
      command,
      program: text(input.program),
      website: input.website && new URL(input.website).origin,
    };
  } else {
    const row = rows.find((item) => item.program.id === installationId);
    if (!row?.program.canSetCommand) throw new Error("Tool unavailable");
    next = { id: installationId, name: row.program.name, command, program: null, website: null };
  }
  if (!next.name || !command) throw new Error("A name and a command are required");
  await refuseWhileUpdating(owner, next.id);
  const { revision, policy, items } = await run(owner.policy.read);
  if (revision !== input.revision)
    throw new Error("Maintenance settings changed. Refresh and retry.");
  const evidence = commandFingerprint(next.id, command);
  const before = items.get(next.id);
  const sameConsent = before?.evidence === evidence && (before.enabled === 1) === input.automatic;
  await run(
    owner.sql.withTransaction(
      Effect.gen(function* () {
        yield* store.save(next, Date.now());
        // Written only when it changed, because this also forgets when the command last ran.
        if (!sameConsent)
          yield* owner.policy.write(revision, policy, {
            id: next.id,
            evidence,
            enabled: input.automatic,
          });
      }),
    ),
  );
  owner.external.delete(next.id);
  owner.toolChanged?.(next.id);
  return next.id;
}

/** Removes a tool the user added, or returns a listed one to its own installer. */
export async function removeOwnCommand(owner: Owner, id: string) {
  const store = ownCommandStore(owner.sql);
  if (!(await run(store.load(id)))) throw new Error("Tool unavailable");
  await refuseWhileUpdating(owner, id);
  await run(store.remove(id));
  owner.external.delete(id);
  owner.toolChanged?.(id);
}
