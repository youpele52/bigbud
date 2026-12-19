import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  link,
  lstat,
  readFile,
  readlink,
  readdir,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname } from "node:path";
import {
  KeybindingRule,
  KeybindingsConfig,
  KeybindingsConfigError,
  MAX_KEYBINDINGS_COUNT,
} from "@bigbud/contracts";
import { Effect, Schema, SchemaGetter } from "effect";

import { compileResolvedKeybindingRule } from "./keybindings.compiler";
import { parseKeybindingShortcut } from "./keybindings.parser";

export interface EditableKeybindingsSnapshot {
  readonly revision: string;
  readonly rules: readonly KeybindingRule[];
  readonly defaults: readonly KeybindingRule[];
}

const absentRevision = "absent";
const KeybindingsConfigPrettyJson = Schema.fromJsonString(KeybindingsConfig).pipe(
  Schema.encode({
    decode: SchemaGetter.parseJson<string>().pipe(
      SchemaGetter.compose(SchemaGetter.stringifyJson({ space: 2 })),
    ),
    encode: SchemaGetter.parseJson<string>().pipe(
      SchemaGetter.compose(SchemaGetter.stringifyJson({ space: 2 })),
    ),
  }),
);

export const encodeEditableRules = (rules: readonly KeybindingRule[]) =>
  Schema.encodeEffect(KeybindingsConfigPrettyJson)(rules).pipe(Effect.map((json) => `${json}\n`));

export function keybindingsSourceRevision(source: string | undefined): string {
  if (source === undefined) return absentRevision;
  return `sha256:${createHash("sha256").update(source, "utf8").digest("hex")}`;
}

function configError(configPath: string, detail: string, cause?: unknown) {
  return new KeybindingsConfigError({ configPath, detail, cause });
}

export function hasKeybindingsRecoveryFile(
  configPath: string,
): Effect.Effect<boolean, KeybindingsConfigError> {
  return Effect.tryPromise({
    try: async () => {
      const prefix = `${basename(configPath)}.`;
      try {
        return (await readdir(dirname(configPath))).some(
          (entry) => entry.startsWith(prefix) && entry.endsWith(".conflict"),
        );
      } catch (cause) {
        if (
          typeof cause === "object" &&
          cause !== null &&
          "code" in cause &&
          cause.code === "ENOENT"
        ) {
          return false;
        }
        throw cause;
      }
    },
    catch: (cause) =>
      configError(configPath, "failed to inspect keybindings recovery files", cause),
  });
}

export function validateEditableRules(
  rules: readonly KeybindingRule[],
  configPath: string,
): Effect.Effect<readonly KeybindingRule[], KeybindingsConfigError> {
  return Effect.gen(function* () {
    if (rules.length > MAX_KEYBINDINGS_COUNT) {
      return yield* Effect.fail(
        configError(configPath, `maximum ${MAX_KEYBINDINGS_COUNT} rules allowed`),
      );
    }
    const validated: KeybindingRule[] = [];
    for (const [index, rawRule] of rules.entries()) {
      if (
        rawRule === null ||
        typeof rawRule !== "object" ||
        Object.keys(rawRule).some((key) => !["key", "command", "when"].includes(key))
      ) {
        return yield* Effect.fail(configError(configPath, `unsupported fields in rule ${index}`));
      }
      const decoded = Schema.decodeUnknownExit(KeybindingRule)(rawRule);
      if (decoded._tag === "Failure") {
        return yield* Effect.fail(configError(configPath, `invalid rule ${index}`, decoded.cause));
      }
      if (!parseKeybindingShortcut(decoded.value.key)) {
        return yield* Effect.fail(configError(configPath, `invalid shortcut in rule ${index}`));
      }
      if (compileResolvedKeybindingRule(decoded.value) === null) {
        return yield* Effect.fail(
          configError(configPath, `invalid shortcut or condition in rule ${index}`),
        );
      }
      validated.push(decoded.value);
    }
    return validated;
  });
}

interface KeybindingsWriteOperations {
  readonly link?: typeof link;
  readonly makeId?: () => string;
  readonly afterSourceCheck?: () => Promise<void>;
  readonly afterInitialVerification?: () => Promise<void>;
}

async function allocateWriteFiles(input: {
  readonly configPath: string;
  readonly content: string;
  readonly needsBackup: boolean;
  readonly operations: KeybindingsWriteOperations;
}): Promise<{ tempPath: string; backupPath: string | undefined; submittedPath: string }> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = (input.operations.makeId ?? randomUUID)();
    const tempPath = `${input.configPath}.${id}.tmp`;
    const backupPath = input.needsBackup ? `${input.configPath}.${id}.conflict` : undefined;
    const submittedPath = `${input.configPath}.${id}.submitted.conflict`;
    let submittedCreated = false;
    try {
      await writeFile(tempPath, input.content, { flag: "wx", mode: 0o600 });
      if ((backupPath && (await pathExists(backupPath))) || (await pathExists(submittedPath))) {
        await unlink(tempPath).catch(() => undefined);
        continue;
      }
      await writeFile(submittedPath, input.content, { flag: "wx", mode: 0o600 });
      submittedCreated = true;
      return { tempPath, backupPath, submittedPath };
    } catch (cause) {
      await unlink(tempPath).catch(() => undefined);
      if (submittedCreated) await unlink(submittedPath).catch(() => undefined);
      if (isAlreadyExists(cause)) continue;
      throw cause;
    }
  }
  throw new Error("could not allocate unique keybindings mutation files");
}

function isAlreadyExists(cause: unknown): boolean {
  return typeof cause === "object" && cause !== null && "code" in cause && cause.code === "EEXIST";
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (cause) {
    if (typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ENOENT") {
      return false;
    }
    throw cause;
  }
}

/**
 * Publish with create-if-absent semantics and recover the displaced source on
 * every failure. If another writer takes the path, retain the original backup.
 */
export async function writeKeybindingsSourceSafely(
  input: {
    readonly configPath: string;
    readonly expectedRevision: string;
    readonly content: string;
  },
  operations: KeybindingsWriteOperations = {},
): Promise<void> {
  const { configPath, expectedRevision, content } = input;
  const { tempPath, backupPath, submittedPath } = await allocateWriteFiles({
    configPath,
    content,
    needsBackup: expectedRevision !== absentRevision,
    operations,
  });
  const linkFile = operations.link ?? link;
  let displaced = false;
  let published = false;
  let preserveSubmitted = false;
  let originalMode: number | undefined;
  let failure: unknown;
  const verifyPublished = async () => {
    if ((await readFile(configPath, "utf8")) !== content) {
      throw new Error("keybindings changed during publication");
    }
  };
  try {
    if (backupPath) {
      const sourceStat = await lstat(configPath);
      if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || sourceStat.nlink !== 1) {
        throw new Error("editing requires a singly-linked regular keybindings file");
      }
      await operations.afterSourceCheck?.();
      await rename(configPath, backupPath);
      displaced = true;
      const displacedStat = await lstat(backupPath);
      if (!displacedStat.isFile() || displacedStat.isSymbolicLink() || displacedStat.nlink !== 1) {
        throw new Error("keybindings source changed to an unsupported file type during edit");
      }
      originalMode = displacedStat.mode & 0o777;
      await chmod(backupPath, 0o600);
      const priorSource = await readFile(backupPath, "utf8");
      if (keybindingsSourceRevision(priorSource) !== expectedRevision) {
        throw new Error("keybindings source changed during edit; reload before saving");
      }
    }
    await linkFile(tempPath, configPath);
    published = true;
    await verifyPublished();
    await operations.afterInitialVerification?.();
    await verifyPublished();
    if (backupPath) {
      await unlink(backupPath);
      displaced = false;
      await verifyPublished();
    }
    await unlink(submittedPath);
  } catch (cause) {
    failure = cause;
    if (displaced && backupPath) {
      try {
        const backupStat = await lstat(backupPath);
        if (backupStat.isSymbolicLink()) {
          await symlink(await readlink(backupPath), configPath);
        } else {
          await linkFile(backupPath, configPath);
        }
        if (originalMode !== undefined) await chmod(configPath, originalMode);
        await unlink(backupPath);
        displaced = false;
      } catch {
        // Never replace a concurrent file; the original backup remains recoverable.
        preserveSubmitted = true;
      }
    }
    preserveSubmitted ||= published;
  } finally {
    await unlink(tempPath).catch(() => undefined);
    if (!preserveSubmitted) await unlink(submittedPath).catch(() => undefined);
  }
  if (failure !== undefined) {
    const retainedFiles = [
      displaced && backupPath ? `original retained at ${backupPath}` : undefined,
      preserveSubmitted ? `submitted version retained at ${submittedPath}` : undefined,
    ].filter((detail): detail is string => detail !== undefined);
    throw new Error(
      `${failure instanceof Error ? failure.message : "keybindings replacement failed"}${
        retainedFiles.length > 0 ? `; ${retainedFiles.join("; ")}` : ""
      }`,
      { cause: failure },
    );
  }
}

export function writeSafeConfigEffect(input: {
  readonly configPath: string;
  readonly expectedRevision: string;
  readonly content: string;
}): Effect.Effect<void, KeybindingsConfigError> {
  return Effect.tryPromise({
    try: () => writeKeybindingsSourceSafely(input),
    catch: (cause) => {
      const code =
        typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
      return configError(
        input.configPath,
        code === "EACCES" || code === "EPERM"
          ? "failed to write keybindings config"
          : cause instanceof Error
            ? cause.message
            : "safe keybindings replacement failed",
        cause,
      );
    },
  });
}
