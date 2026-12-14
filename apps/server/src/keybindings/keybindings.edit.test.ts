import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  link as createHardLink,
  lstat,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { keybindingsSourceRevision, writeKeybindingsSourceSafely } from "./keybindings.edit";

const withTempDirectory = (run: (directory: string) => Promise<void>) =>
  Effect.promise(async () => {
    const directory = await mkdtemp(join(tmpdir(), "bigbud-keybindings-mutation-"));
    try {
      await run(directory);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

const isFailure = async (promise: Promise<unknown>, message: string) => {
  try {
    await promise;
  } catch (error) {
    assert.include(String(error), message);
    return;
  }
  assert.fail("expected keybindings mutation to fail");
};

it.effect("restores the original source after publication hard-link failure", () =>
  withTempDirectory(async (directory) => {
    const configPath = join(directory, "keybindings.json");
    const original = '[{"key":"mod+x","command":"terminal.toggle"}]';
    await writeFile(configPath, original, { mode: 0o640 });
    await isFailure(
      writeKeybindingsSourceSafely(
        {
          configPath,
          expectedRevision: keybindingsSourceRevision(original),
          content: "[]\n",
        },
        {
          link: async (source, destination) => {
            if (source.toString().endsWith(".tmp") && destination === configPath) {
              throw Object.assign(new Error("injected hard-link failure"), { code: "EIO" });
            }
            await createHardLink(source, destination);
          },
        },
      ),
      "injected hard-link failure",
    );
    assert.equal(await readFile(configPath, "utf8"), original);
    assert.equal((await stat(configPath)).mode & 0o777, 0o640);
    assert.deepEqual(await readdir(directory), ["keybindings.json"]);
  }),
);

it.effect("retains a private recovery backup when restoration itself fails", () =>
  withTempDirectory(async (directory) => {
    const configPath = join(directory, "keybindings.json");
    const original = '[{"key":"mod+x","command":"terminal.toggle"}]';
    await writeFile(configPath, original);
    await isFailure(
      writeKeybindingsSourceSafely(
        {
          configPath,
          expectedRevision: keybindingsSourceRevision(original),
          content: "[]\n",
        },
        {
          link: async () => {
            throw Object.assign(new Error("injected link failure"), { code: "EIO" });
          },
        },
      ),
      "original retained at",
    );
    assert.isFalse((await readdir(directory)).includes("keybindings.json"));
    const files = await readdir(directory);
    const recoveryFile = files.find(
      (name) => name.endsWith(".conflict") && !name.endsWith(".submitted.conflict"),
    );
    const submittedFile = files.find((name) => name.endsWith(".submitted.conflict"));
    assert.isDefined(recoveryFile);
    assert.isDefined(submittedFile);
    assert.equal(await readFile(join(directory, recoveryFile!), "utf8"), original);
    assert.equal(await readFile(join(directory, submittedFile!), "utf8"), "[]\n");
    assert.equal((await stat(join(directory, recoveryFile!))).mode & 0o777, 0o600);
  }),
);

it.effect("rejects stale source without losing the moved version", () =>
  withTempDirectory(async (directory) => {
    const configPath = join(directory, "keybindings.json");
    const current = '[{"key":"mod+y","command":"terminal.toggle"}]';
    await writeFile(configPath, current);
    await isFailure(
      writeKeybindingsSourceSafely({
        configPath,
        expectedRevision: keybindingsSourceRevision("[]"),
        content: "[]\n",
      }),
      "source changed during edit",
    );
    assert.equal(await readFile(configPath, "utf8"), current);
    assert.deepEqual(await readdir(directory), ["keybindings.json"]);
  }),
);

it.effect("keeps a concurrent replacement and leaves the displaced source recoverable", () =>
  withTempDirectory(async (directory) => {
    const configPath = join(directory, "keybindings.json");
    const original = '[{"key":"mod+x","command":"terminal.toggle"}]';
    const competitor = '[{"key":"mod+z","command":"terminal.toggle"}]';
    await writeFile(configPath, original);
    await isFailure(
      writeKeybindingsSourceSafely(
        {
          configPath,
          expectedRevision: keybindingsSourceRevision(original),
          content: "[]\n",
        },
        {
          link: async (source, destination) => {
            if (source.toString().endsWith(".tmp") && destination === configPath) {
              await writeFile(configPath, competitor, { flag: "wx" });
            }
            await createHardLink(source, destination);
          },
        },
      ),
      "original retained at",
    );
    assert.equal(await readFile(configPath, "utf8"), competitor);
    const files = await readdir(directory);
    const recoveryFile = files.find(
      (name) => name.endsWith(".conflict") && !name.endsWith(".submitted.conflict"),
    );
    const submittedFile = files.find((name) => name.endsWith(".submitted.conflict"));
    assert.isDefined(recoveryFile);
    assert.isDefined(submittedFile);
    assert.equal(await readFile(join(directory, recoveryFile!), "utf8"), original);
    assert.equal(await readFile(join(directory, submittedFile!), "utf8"), "[]\n");
    assert.isFalse(files.some((name) => name.endsWith(".tmp")));
  }),
);

it.effect("preserves submitted bytes if an external editor replaces the path before cleanup", () =>
  withTempDirectory(async (directory) => {
    const configPath = join(directory, "keybindings.json");
    const competitorPath = join(directory, "competitor.json");
    const original = '[{"key":"mod+x","command":"terminal.toggle"}]';
    const competitor = '[{"key":"mod+z","command":"terminal.toggle"}]';
    await writeFile(configPath, original);
    await isFailure(
      writeKeybindingsSourceSafely(
        {
          configPath,
          expectedRevision: keybindingsSourceRevision(original),
          content: "[]\n",
        },
        {
          afterInitialVerification: async () => {
            await writeFile(competitorPath, competitor);
            await rename(competitorPath, configPath);
          },
        },
      ),
      "submitted version retained at",
    );
    assert.equal(await readFile(configPath, "utf8"), competitor);
    const files = await readdir(directory);
    const originalBackup = files.find(
      (name) => name.endsWith(".conflict") && !name.endsWith(".submitted.conflict"),
    );
    const submittedBackup = files.find((name) => name.endsWith(".submitted.conflict"));
    assert.isDefined(originalBackup);
    assert.isDefined(submittedBackup);
    assert.equal(await readFile(join(directory, originalBackup!), "utf8"), original);
    assert.equal(await readFile(join(directory, submittedBackup!), "utf8"), "[]\n");
  }),
);

it.effect("does not overwrite colliding artifacts and publishes via a hard link", () =>
  withTempDirectory(async (directory) => {
    const configPath = join(directory, "keybindings.json");
    const original = '[{"key":"mod+x","command":"terminal.toggle"}]';
    const occupiedBackup = `${configPath}.fixed.conflict`;
    await writeFile(configPath, original);
    await writeFile(occupiedBackup, "keep this recovery file");
    const ids = ["fixed", "next"];
    let hardLinked = false;
    await writeKeybindingsSourceSafely(
      {
        configPath,
        expectedRevision: keybindingsSourceRevision(original),
        content: "[]\n",
      },
      {
        makeId: () => ids.shift() ?? "last",
        link: async (source, destination) => {
          await createHardLink(source, destination);
          if (source.toString().endsWith(".tmp") && destination === configPath) {
            const sourceStat = await stat(source);
            const destinationStat = await stat(destination);
            hardLinked = sourceStat.ino === destinationStat.ino;
          }
        },
      },
    );
    assert.isTrue(hardLinked);
    assert.equal(await readFile(occupiedBackup, "utf8"), "keep this recovery file");
    assert.equal(await readFile(configPath, "utf8"), "[]\n");
    assert.deepEqual((await readdir(directory)).toSorted(), [
      "keybindings.json",
      "keybindings.json.fixed.conflict",
    ]);
  }),
);

it.effect("rejects symlink sources without touching the target", () =>
  withTempDirectory(async (directory) => {
    const targetPath = join(directory, "original.json");
    const configPath = join(directory, "keybindings.json");
    const original = '[{"key":"mod+x","command":"terminal.toggle"}]';
    await writeFile(targetPath, original);
    await symlink(targetPath, configPath);
    await isFailure(
      writeKeybindingsSourceSafely({
        configPath,
        expectedRevision: keybindingsSourceRevision(original),
        content: "[]\n",
      }),
      "singly-linked regular keybindings file",
    );
    assert.isTrue((await lstat(configPath)).isSymbolicLink());
    assert.equal(await readFile(targetPath, "utf8"), original);
    assert.deepEqual((await readdir(directory)).toSorted(), ["keybindings.json", "original.json"]);
  }),
);

it.effect("restores a symlink safely if the source changes type during displacement", () =>
  withTempDirectory(async (directory) => {
    const configPath = join(directory, "keybindings.json");
    const targetPath = join(directory, "link-target.json");
    const stagedLinkPath = join(directory, "replacement-link.json");
    const original = '[{"key":"mod+x","command":"terminal.toggle"}]';
    const targetContents = "external target remains untouched";
    await writeFile(configPath, original);
    await writeFile(targetPath, targetContents);
    await isFailure(
      writeKeybindingsSourceSafely(
        {
          configPath,
          expectedRevision: keybindingsSourceRevision(original),
          content: "[]\n",
        },
        {
          afterSourceCheck: async () => {
            await symlink(targetPath, stagedLinkPath);
            await rename(stagedLinkPath, configPath);
          },
        },
      ),
      "unsupported file type during edit",
    );
    assert.isTrue((await lstat(configPath)).isSymbolicLink());
    assert.equal(await readFile(configPath, "utf8"), targetContents);
    assert.equal(await readFile(targetPath, "utf8"), targetContents);
    assert.deepEqual((await readdir(directory)).toSorted(), [
      "keybindings.json",
      "link-target.json",
    ]);
  }),
);

it.effect("rejects multiply-linked sources without changing aliases or modes", () =>
  withTempDirectory(async (directory) => {
    const configPath = join(directory, "keybindings.json");
    const aliasPath = join(directory, "alias.json");
    const original = '[{"key":"mod+x","command":"terminal.toggle"}]';
    await writeFile(configPath, original, { mode: 0o640 });
    await createHardLink(configPath, aliasPath);
    await isFailure(
      writeKeybindingsSourceSafely({
        configPath,
        expectedRevision: keybindingsSourceRevision(original),
        content: "[]\n",
      }),
      "singly-linked regular keybindings file",
    );
    assert.equal(await readFile(configPath, "utf8"), original);
    assert.equal(await readFile(aliasPath, "utf8"), original);
    assert.equal((await stat(aliasPath)).mode & 0o777, 0o640);
    assert.deepEqual((await readdir(directory)).toSorted(), ["alias.json", "keybindings.json"]);
  }),
);
