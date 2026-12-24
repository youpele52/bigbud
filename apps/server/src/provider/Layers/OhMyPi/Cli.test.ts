import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

import { getOhMyPiVersion, ohMyPiEnv } from "./Cli.ts";

it("excludes Pi profile and server variables without mutating the parent", () => {
  vi.stubEnv("PI_CODING_AGENT_DIR", "fixture-pi");
  vi.stubEnv("BIGBUD_TEST", "fixture-server");
  vi.stubEnv("OMP_AGENT_DIR", "fixture-omp");
  try {
    const env = ohMyPiEnv();
    expect(env.PI_CODING_AGENT_DIR).toBeUndefined();
    expect(env.BIGBUD_TEST).toBeUndefined();
    expect(env.OMP_AGENT_DIR).toBe("fixture-omp");
    expect(process.env.PI_CODING_AGENT_DIR).toBe("fixture-pi");
  } finally {
    vi.unstubAllEnvs();
  }
});

it.skipIf(process.platform === "win32")(
  "recognizes omp versions without accepting Pi or dropping prerelease suffixes",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "omp version "));
    try {
      const binary = join(directory, "omp fixture");
      const install = (output: string) =>
        writeFile(binary, `#!/bin/sh\n[ "$1" = --version ] && printf '%s\\n' '${output}'\n`, {
          mode: 0o700,
        });
      await install("omp/19.8.9-beta.1");
      await expect(getOhMyPiVersion(binary)).resolves.toBe("19.8.9-beta.1");
      await install("pi/19.8.9");
      await expect(getOhMyPiVersion(binary)).rejects.toThrow(/Unrecognized/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
