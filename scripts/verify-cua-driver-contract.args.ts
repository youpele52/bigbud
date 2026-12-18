import type {
  CuaDriverKnownVersion,
  CuaDriverRuntimeArch,
  CuaDriverRuntimePlatform,
} from "@bigbud/shared/cua-driver/release";

/** Exhaustive, so a new `CuaDriverKnownVersion` fails typecheck until it is listed here. */
const KNOWN_VERSIONS: Readonly<Record<CuaDriverKnownVersion, true>> = {
  "0.9.1": true,
  "0.38.0": true,
  "0.76.3": true,
};

const PLATFORMS: ReadonlyArray<CuaDriverRuntimePlatform> = ["darwin", "linux", "win32"];
const ARCHES: ReadonlyArray<CuaDriverRuntimeArch> = ["arm64", "x64"];

export const CUA_DRIVER_CONTRACT_USAGE =
  "Usage: bun run scripts/verify-cua-driver-contract.ts --version <0.9.1|0.38.0|0.76.3> [--record]";

export interface CuaDriverContractArgs {
  readonly version: CuaDriverKnownVersion;
  /** Compare-only (no repository writes) unless explicitly `--record`. */
  readonly record: boolean;
}

export function isCuaDriverKnownVersion(value: string): value is CuaDriverKnownVersion {
  return Object.hasOwn(KNOWN_VERSIONS, value);
}

export function parseCuaDriverContractArgs(argv: ReadonlyArray<string>): CuaDriverContractArgs {
  let version: string | undefined;
  let record = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--record") {
      if (record) throw new Error(`--record was given twice. ${CUA_DRIVER_CONTRACT_USAGE}`);
      record = true;
    } else if (argument === "--version") {
      if (version !== undefined) {
        throw new Error(`--version was given twice. ${CUA_DRIVER_CONTRACT_USAGE}`);
      }
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`--version requires a value. ${CUA_DRIVER_CONTRACT_USAGE}`);
      }
      version = value;
      index += 1;
    } else {
      throw new Error(`Unknown argument '${argument}'. ${CUA_DRIVER_CONTRACT_USAGE}`);
    }
  }
  if (version === undefined) {
    throw new Error(`--version is required. ${CUA_DRIVER_CONTRACT_USAGE}`);
  }
  if (!isCuaDriverKnownVersion(version)) {
    throw new Error(`Unknown Cua Driver version '${version}'. ${CUA_DRIVER_CONTRACT_USAGE}`);
  }
  return { version, record };
}

export function cuaDriverContractHostTarget(
  platform: string,
  arch: string,
): { readonly platform: CuaDriverRuntimePlatform; readonly arch: CuaDriverRuntimeArch } {
  const knownPlatform = PLATFORMS.find((entry) => entry === platform);
  if (!knownPlatform) throw new Error(`Unsupported fixture platform '${platform}'.`);
  const knownArch = ARCHES.find((entry) => entry === arch);
  if (!knownArch) throw new Error(`Unsupported fixture architecture '${arch}'.`);
  return { platform: knownPlatform, arch: knownArch };
}
