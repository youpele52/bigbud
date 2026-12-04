import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { TransferExecutionRow } from "./transferJournal.ts";
import { TransferGrantError } from "./transferGrantAuthority.ts";
import { resolvePublishedOutputLocation } from "./transferPublishedGrant.resolve.ts";

const roots: string[] = [];
const workspace = async () => {
  const root = await mkdtemp(join(tmpdir(), "bigbud-published-grant-"));
  roots.push(root);
  await mkdir(join(root, "Downloads"));
  const path = join(root, "Downloads", "result.txt");
  await writeFile(path, "published");
  return {
    root: await realpath(root),
    destinationRoot: await realpath(join(root, "Downloads")),
    path: await realpath(path),
  };
};
const snapshot = (path: string, state: TransferSnapshot["state"] = "done"): TransferSnapshot => ({
  transferId: "cd".repeat(16),
  state,
  bytesDone: 1,
  bytesTotal: 1,
  filesDone: 1,
  filesTotal: 1,
  savedByDelta: 0,
  warnings: [],
  published: [{ sourcePath: "source.txt", destinationPath: path, renamed: false }],
});
const execution = (root: string): TransferExecutionRow => ({
  transferId: "cd".repeat(16),
  direction: "download",
  kind: "agent",
  state: "done",
  sourceTargetId: "ssh:host=box",
  sourceRoot: "/srv/project",
  sourcePaths: ["source.txt"],
  destinationTargetId: null,
  destinationRoot: root,
  destinationRelative: "Downloads",
  placement: "tree",
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
});

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("published transfer output authorization", () => {
  it.each(["agent", "directSsh"] as const)(
    "only resolves an exact journaled local download from %s",
    async (kind) => {
      const fixture = await workspace();
      const authorized = { ...execution(fixture.root), kind };
      const output = await resolvePublishedOutputLocation({
        snapshot: snapshot(fixture.path),
        execution: authorized,
        destinationPath: fixture.path,
      });
      expect(output).toEqual({
        canonicalLocalPath: fixture.path,
        destinationRoot: fixture.destinationRoot,
      });
      for (const invalid of [
        {
          snapshot: snapshot(fixture.path, "running"),
          execution: authorized,
          destinationPath: fixture.path,
        },
        {
          snapshot: snapshot(fixture.path),
          execution: { ...authorized, direction: "upload" as const },
          destinationPath: fixture.path,
        },
        {
          snapshot: snapshot(fixture.path),
          execution: { ...authorized, kind: "browserUpload" as const },
          destinationPath: fixture.path,
        },
        {
          snapshot: snapshot(fixture.path),
          execution: { ...authorized, destinationTargetId: "ssh:host=box" },
          destinationPath: fixture.path,
        },
        {
          snapshot: snapshot(fixture.path),
          execution: authorized,
          destinationPath: join(fixture.destinationRoot, "other.txt"),
        },
        {
          snapshot: snapshot(fixture.path),
          execution: { ...authorized, destinationRelative: "../" },
          destinationPath: fixture.path,
        },
      ]) {
        await expect(resolvePublishedOutputLocation(invalid)).rejects.toBeInstanceOf(
          TransferGrantError,
        );
      }
    },
  );

  it("accepts a published directory for Finder but not an unjournaled sibling", async () => {
    const fixture = await workspace();
    const folder = join(fixture.destinationRoot, "folder");
    await mkdir(folder);
    const request = {
      snapshot: snapshot(folder),
      execution: { ...execution(fixture.root), kind: "directSsh" as const },
      destinationPath: folder,
    };
    await expect(resolvePublishedOutputLocation(request)).resolves.toEqual({
      canonicalLocalPath: folder,
      destinationRoot: fixture.destinationRoot,
    });
    await expect(
      resolvePublishedOutputLocation({ ...request, destinationPath: fixture.path }),
    ).rejects.toBeInstanceOf(TransferGrantError);
  });

  it("rejects symlink outputs and roots outside the destination folder", async () => {
    const fixture = await workspace();
    const link = join(fixture.destinationRoot, "link.txt");
    await symlink(fixture.path, link);
    await expect(
      resolvePublishedOutputLocation({
        snapshot: snapshot(link),
        execution: execution(fixture.root),
        destinationPath: link,
      }),
    ).rejects.toBeInstanceOf(TransferGrantError);
    await expect(
      resolvePublishedOutputLocation({
        snapshot: snapshot(fixture.path),
        execution: execution(fixture.root),
        destinationPath: fixture.root,
      }),
    ).rejects.toBeInstanceOf(TransferGrantError);
    const outsideFile = join(fixture.root, "outside.txt");
    const nestedLink = join(fixture.destinationRoot, "nested-link");
    await writeFile(outsideFile, "outside");
    await symlink(fixture.root, nestedLink);
    const escaped = join(nestedLink, "outside.txt");
    await expect(
      resolvePublishedOutputLocation({
        snapshot: snapshot(escaped),
        execution: execution(fixture.root),
        destinationPath: escaped,
      }),
    ).rejects.toBeInstanceOf(TransferGrantError);
  });
});
