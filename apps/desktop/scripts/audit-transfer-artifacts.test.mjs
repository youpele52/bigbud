import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, test } from "vitest";
import { auditArtifacts } from "./audit-transfer-artifacts.mjs";

const roots = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "bigbud-transfer-audit-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("accepts a packaged tree without rsync references", async () => {
  const root = await fixture();
  await mkdir(join(root, "Contents", "Resources"), { recursive: true });
  await writeFile(
    join(root, "Contents", "Resources", "bigbud-remote-agent"),
    "agent transfer.delta",
  );
  expect(await auditArtifacts([root])).toEqual([]);
});

test("flags a bundled rsync executable and command invocation", async () => {
  const root = await fixture();
  await writeFile(join(root, "rsync"), "binary");
  await writeFile(join(root, "launcher.js"), 'spawn("/usr/bin/rsync", ["--server"]);');
  await writeFile(join(root, "agent.rs"), 'std::process::Command::new("rsync");');
  const findings = await auditArtifacts([root]);
  expect(findings.map(({ issue }) => issue).toSorted()).toEqual(
    ["rsync executable", "rsync tool invocation", "rsync tool invocation"].toSorted(),
  );
});

test("finds command signatures across file chunks and executable symlinks", async () => {
  const root = await fixture();
  const launcher = join(root, "launcher.js");
  await writeFile(launcher, `${"x".repeat(65_535)}/usr/bin/rsync --archive`);
  await expect(auditArtifacts([root])).resolves.toEqual([
    { file: launcher, issue: "rsync command string" },
  ]);
  await rm(launcher);
  await writeFile(join(root, "agent"), "not an rsync executable");
  const { symlink } = await import("node:fs/promises");
  await symlink("agent", join(root, "rsync"));
  await expect(auditArtifacts([root])).resolves.toContainEqual({
    file: join(root, "rsync"),
    issue: "rsync executable",
  });
});

test("rejects opaque package archives instead of reporting a false pass", async () => {
  const root = await fixture();
  const archive = join(root, "desktop.dmg");
  await writeFile(archive, "opaque package bytes");
  await expect(auditArtifacts([archive])).rejects.toThrow(
    "Expand packaged archives before auditing",
  );
});

test("requires at least one artifact path", async () => {
  await expect(auditArtifacts([])).rejects.toThrow("Pass one or more packaged artifact paths");
});
