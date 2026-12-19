import * as NodeServices from "@effect/platform-node/NodeServices";
import { NetService } from "@bigbud/shared/Net";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as CliError from "effect/cli/CliError";
import { Command } from "effect/cli";

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ownershipStateDir } from "@bigbud/shared/backendOwnership.paths";

import { acquireStateDirLock } from "../startup/stateDirLock.ts";
import { cli } from "./cli.ts";

const CliRuntimeLayer = Layer.mergeAll(NodeServices.layer, NetService.layer);

// effect/cli 4.2 reports every parse/validation failure as ShowHelp (help plus
// the wrapped errors on stderr, exit code 1); unwrap the single cause.
const expectSingleHelpError = (error: unknown) => {
  if (!CliError.isCliError(error)) {
    assert.fail(`Expected CliError, got ${String(error)}`);
  }
  if (error._tag !== "ShowHelp") {
    assert.fail(`Expected ShowHelp, got ${error._tag}`);
  }
  assert.equal(error.errors.length, 1);
  return error.errors[0]!;
};

it.layer(NodeServices.layer)("cli log-level parsing", (it) => {
  it.effect("accepts the built-in lowercase log-level flag values", () =>
    Command.runWith(cli, { version: "0.0.0" })(["--log-level", "debug", "--version"]).pipe(
      Effect.provide(CliRuntimeLayer),
    ),
  );

  it.effect("rejects invalid log-level casing before launching the server", () =>
    Effect.gen(function* () {
      const error = yield* Command.runWith(cli, { version: "0.0.0" })([
        "--log-level",
        "Debug",
      ]).pipe(Effect.provide(CliRuntimeLayer), Effect.flip);

      const cause = expectSingleHelpError(error);
      if (cause._tag !== "InvalidValue") {
        assert.fail(`Expected InvalidValue, got ${cause._tag}`);
      }
      assert.equal(cause.option, "log-level");
      assert.equal(cause.value, "Debug");
    }),
  );

  it.effect("parses canonical cleanup dry-run and apply safety flags", () =>
    Effect.gen(function* () {
      yield* Command.runWith(cli, { version: "0.0.0" })([
        "canonical-thread-cleanup",
        "--help",
        "--limit",
        "1",
      ]).pipe(Effect.provide(CliRuntimeLayer));

      const error = yield* Command.runWith(cli, { version: "0.0.0" })([
        "canonical-thread-cleanup",
        "--limit",
        "1",
        "--apply",
      ]).pipe(Effect.provide(CliRuntimeLayer), Effect.flip);
      assert.match(String(error), /--apply requires --server-stopped/);
    }),
  );

  it.effect("requires a cleanup limit", () =>
    Effect.gen(function* () {
      const error = yield* Command.runWith(cli, { version: "0.0.0" })([
        "canonical-thread-cleanup",
      ]).pipe(Effect.provide(CliRuntimeLayer), Effect.flip);
      const cause = expectSingleHelpError(error);
      if (cause._tag !== "MissingOption") {
        assert.fail(`Expected MissingOption, got ${cause._tag}`);
      }
      assert.equal(cause.option, "limit");
    }),
  );

  it.effect("rejects a cleanup limit outside the bounded range", () =>
    Effect.gen(function* () {
      const error = yield* Command.runWith(cli, { version: "0.0.0" })([
        "canonical-thread-cleanup",
        "--limit",
        "51",
      ]).pipe(Effect.provide(CliRuntimeLayer), Effect.flip);
      const cause = expectSingleHelpError(error);
      if (cause._tag !== "InvalidValue") {
        assert.fail(`Expected InvalidValue, got ${cause._tag}`);
      }
      assert.equal(cause.option, "limit");
      assert.equal(cause.value, "51");
    }),
  );

  it.effect("requires server shutdown confirmation for legacy orphan recovery", () =>
    Effect.gen(function* () {
      const error = yield* Command.runWith(cli, { version: "0.0.0" })([
        "legacy-orphan-recovery",
        "--apply",
      ]).pipe(Effect.provide(CliRuntimeLayer), Effect.flip);
      assert.match(String(error), /--apply requires --server-stopped/);
    }),
  );

  it.effect("refuses canonical event compaction while a live backend holds the lock", () =>
    Effect.gen(function* () {
      const baseDir = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "bigbud-cli-lock-")));
      const stateDir = ownershipStateDir(baseDir, false);
      const held = yield* Effect.promise(() => acquireStateDirLock({ stateDir, port: 3773 }));
      const error = yield* Command.runWith(cli, { version: "0.0.0" })([
        "canonical-event-compaction",
        "--apply",
        "--server-stopped",
        "--base-dir",
        baseDir,
      ]).pipe(
        Effect.provide(CliRuntimeLayer),
        Effect.flip,
        Effect.ensuring(Effect.promise(held.release)),
      );
      assert.match(String(error), /writes the bigbud database and needs exclusive access/);
      yield* Effect.promise(() => rm(baseDir, { recursive: true, force: true }));
    }),
  );

  it.effect("accepts bounded canonical event compaction flags in dry-run mode", () =>
    Command.runWith(cli, { version: "0.0.0" })([
      "canonical-event-compaction",
      "--batch-size",
      "25",
      "--passes",
      "2",
      "--help",
    ]).pipe(Effect.provide(CliRuntimeLayer)),
  );
});
