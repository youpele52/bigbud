#!/usr/bin/env node
import { createReadStream } from "node:fs";
import { lstat, readdir, readlink } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const forbidden = [
  {
    name: "rsync tool invocation",
    pattern:
      /\b(?:exec|spawn|execFile|execSync|spawnSync|execFileSync|execa|system|popen|Command(?:::|\.)new|subprocess\.(?:run|Popen))\s*\(?\s*["'`](?:[^"'`]*\/)?rsync(?:\.exe)?["'`]/i,
  },
  {
    name: "rsync command string",
    pattern: /\brsync(?:\.exe)?\s+(?:--[a-zA-Z0-9][\w-]*|-[a-zA-Z])/i,
  },
];
const OVERLAP_BYTES = 128;
const UNEXPANDED_ARCHIVE_SUFFIXES = [
  ".appimage",
  ".asar",
  ".cab",
  ".deb",
  ".dmg",
  ".gz",
  ".msi",
  ".pkg",
  ".rpm",
  ".tar",
  ".tar.gz",
  ".tgz",
  ".xz",
  ".zip",
  ".zst",
];

function assertExpandedArtifact(path) {
  const name = basename(path).toLowerCase();
  if (UNEXPANDED_ARCHIVE_SUFFIXES.some((suffix) => name.endsWith(suffix))) {
    throw new Error(`Expand packaged archives before auditing: ${path}`);
  }
}

async function collectFiles(path) {
  const info = await lstat(path);
  if (info.isFile() || info.isSymbolicLink()) return [path];
  if (!info.isDirectory()) return [];
  const entries = await readdir(path, { withFileTypes: true });
  const nested = await Promise.all(entries.map((entry) => collectFiles(join(path, entry.name))));
  return nested.flat();
}

async function containsSignature(path, pattern) {
  let overlap = "";
  for await (const chunk of createReadStream(path)) {
    const text = overlap + chunk.toString("latin1");
    if (pattern.test(text)) return true;
    overlap = text.slice(-OVERLAP_BYTES);
  }
  return false;
}

export async function auditArtifacts(paths) {
  if (paths.length === 0) throw new Error("Pass one or more packaged artifact paths to audit.");
  const findings = [];
  for (const input of paths) {
    const root = resolve(input);
    for (const file of await collectFiles(root)) {
      assertExpandedArtifact(file);
      const name = basename(file).toLowerCase();
      if (name === "rsync" || name === "rsync.exe") {
        findings.push({ file, issue: "rsync executable" });
      }
      const info = await lstat(file);
      if (info.isSymbolicLink()) {
        const target = await readlink(file);
        if (
          basename(target).toLowerCase() === "rsync" ||
          basename(target).toLowerCase() === "rsync.exe"
        ) {
          findings.push({ file, issue: "symlink to rsync executable" });
        }
        continue;
      }
      if (!info.isFile()) continue;
      for (const rule of forbidden) {
        if (await containsSignature(file, rule.pattern)) findings.push({ file, issue: rule.name });
      }
    }
  }
  return findings;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const findings = await auditArtifacts(process.argv.slice(2));
    if (findings.length) {
      for (const finding of findings) process.stderr.write(`${finding.file}: ${finding.issue}\n`);
      process.exitCode = 1;
    } else {
      process.stdout.write("No bundled rsync executable or command-invocation signatures found.\n");
    }
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
