/**
 * Official npm metadata captured 2026-12-23: `@microsoft/copilot-sdk` 2.0.16 (latest stable,
 * published 2026-12-18) declares `copilotCliVersion` 1.0.129, which reports SDK protocol 4.
 */
export const COPILOT_RUNTIME_VERSION = "1.0.129";
export const COPILOT_RUNTIME_SDK_VERSION = "2.0.16";

/**
 * Non-binary files in every 1.0.129 platform package, verified against all eight registry
 * archives on 2026-12-23. Re-check whenever the version above changes: extraction rejects any
 * member not listed here, so a stale list breaks every install and update.
 */
const COPILOT_RUNTIME_SUPPORT_FILES = [
  "package.json",
  "LICENSE.md",
  "README.md",
  "Unicode.LICENSE.txt",
] as const;

const RELEASES = {
  "darwin-arm64": [
    "fH9f3y6NFDHJboy/Gy0BmlrV19vC2Aq83HwHBmDhbHUDKgZURWu2NBu4t7SXpJgYyX/TJK/2swJOo3MdmN8SSg==",
    235562152,
    173759084,
  ],
  "darwin-x64": [
    "ieynTbG/QJMnXveWCVRpsRS92NY9sJVqZrju4wZnMQUEzPF9wO0wtC3KoGJeACkpwVeYBpH+NCGLCOsgWJ4ecQ==",
    246083260,
    182284795,
  ],
  "linux-arm64": [
    "5kkwnnEWwznzaC6Bc/75+a9K6KQXs2bPmi30ga4cdiyp9AAinluh3ewnQLq7Qs65U1MC8Ro8HQE56+LwDMvmZA==",
    247181209,
    183971318,
  ],
  "linux-x64": [
    "1LcDFLzfkcIRhGK4nyaPLaASjb28THwld+Q1ZLLihVL1ok1AjRk0y7BRzvVvaefQnd1nDTAybAuq/6/XGqw8Rw==",
    258302325,
    190067851,
  ],
  "linuxmusl-arm64": [
    "vel6nJV5p3XKul9jBo5okxfaemoa5iG2QqSUQk/dYuWVw34XRzqEJV02Fl/h91y5i/eYyv0gKaUfDeP4GdAvlw==",
    245548108,
    177914016,
  ],
  "linuxmusl-x64": [
    "8p6qwz9FfeVztZw4+8CBdL/VdgIkFFJzBktmWuZUdMq7mYlT7dUxhu7vY1OHfCl5L53Ecn3y8K1LpAS8HI3BcQ==",
    264561264,
    192930704,
  ],
  "win32-arm64": [
    "WbrTj0/RDx7Ii7RXS/qMQI50Huqg0sYGAtaCsAUnMks3sF5EByHcfoE66nUHnCaTGWRmIXov5vb6ubI804aLcQ==",
    213843118,
    164491156,
  ],
  "win32-x64": [
    "j+84j4psMS030DJeciojt59YB3XfERP17F9yfBHocqYgEZoamKf8acMeLFVUe3+G3Dzixd+YJ7iFpS+LzcL96w==",
    217453730,
    161321978,
  ],
} as const;

export type CopilotRuntimeTarget = keyof typeof RELEASES;

export interface CopilotRuntimeRelease {
  readonly version: string;
  readonly target: CopilotRuntimeTarget;
  readonly packageName: string;
  readonly binaryName: "copilot" | "copilot.exe";
  /** Every archive member, binary included; extraction requires exactly this set. */
  readonly memberNames: readonly string[];
  readonly url: string;
  readonly integrity: string;
  /** Uncompressed package files, never an estimate of archive download size. */
  readonly unpackedBytes: number;
  /** Exact compressed length captured from the official registry's Content-Range. */
  readonly archiveBytes: number;
}

export function copilotNativePackageName(input: {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly isMusl: boolean;
}): string | undefined {
  if (input.arch !== "arm64" && input.arch !== "x64") return undefined;
  const platform = input.platform === "linux" && input.isMusl ? "linuxmusl" : input.platform;
  const target = `${platform}-${input.arch}`;
  return Object.hasOwn(RELEASES, target) ? `@github/copilot-${target}` : undefined;
}

/** Selects only an audited pinned release; unsupported platforms never fall back. */
export function resolveCopilotRuntimeRelease(input: {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly isMusl: boolean;
}): CopilotRuntimeRelease {
  const packageName = copilotNativePackageName(input);
  if (!packageName) {
    throw new Error(`No Copilot runtime release for ${input.platform}/${input.arch}`);
  }
  const target = packageName.slice("@github/copilot-".length) as CopilotRuntimeTarget;
  const [sha512, unpackedBytes, archiveBytes] = RELEASES[target];
  const binaryName = input.platform === "win32" ? "copilot.exe" : "copilot";
  return {
    version: COPILOT_RUNTIME_VERSION,
    target,
    packageName,
    binaryName,
    memberNames: [binaryName, ...COPILOT_RUNTIME_SUPPORT_FILES].map((name) => `package/${name}`),
    url: `https://registry.npmjs.org/${packageName}/-/copilot-${target}-${COPILOT_RUNTIME_VERSION}.tgz`,
    integrity: `sha512-${sha512}`,
    unpackedBytes,
    archiveBytes,
  };
}
