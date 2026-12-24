import * as Crypto from "node:crypto";
import * as FS from "node:fs";

import {
  cuaDriverStateEnvironment,
  makeCuaDriverChildEnvironment,
} from "@bigbud/shared/cua-driver/childEnvironment";
import { parseCuaDriverManifest, type CuaDriverManifest } from "@bigbud/shared/cua-driver/manifest";
import { CUA_DRIVER_POLICY_SHA256 } from "@bigbud/shared/cua-driver/policy";

import { runCommand } from "./cuaDriver.process";

export function cuaDriverPolicyDigest(policyPath: string): string {
  return Crypto.createHash("sha256").update(FS.readFileSync(policyPath)).digest("hex");
}

/** Exact bytes: the legacy v1 digest unless a release profile names another. */
export function validateCuaDriverPolicy(
  policyPath: string,
  expectedSha256: string = CUA_DRIVER_POLICY_SHA256,
): void {
  if (cuaDriverPolicyDigest(policyPath) !== expectedSha256) {
    throw new Error("Computer Use runtime policy does not match the pinned policy digest.");
  }
}

export async function validateCuaDriverRuntime(
  binaryPath: string,
  policyPath?: string,
  stateHome?: string,
  timeoutMs?: number,
): Promise<CuaDriverManifest> {
  if (policyPath) validateCuaDriverPolicy(policyPath);
  const result = await runCommand(
    binaryPath,
    ["manifest"],
    makeCuaDriverChildEnvironment(
      process.env,
      stateHome ? cuaDriverStateEnvironment(stateHome) : {},
    ),
    ...(timeoutMs === undefined ? [] : [timeoutMs]),
  );
  if (result.code !== 0) {
    throw new Error(result.stderr || "Computer Use runtime manifest command failed.");
  }
  const manifest = parseCuaDriverManifest(JSON.parse(result.stdout) as unknown);
  if (FS.realpathSync(manifest.binary_path) !== FS.realpathSync(binaryPath)) {
    throw new Error("Computer Use runtime manifest resolved a different executable.");
  }
  return manifest;
}
