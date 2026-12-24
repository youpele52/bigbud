import { execFile, type ExecFileOptionsWithStringEncoding } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

export type ClaudeMcpDelivery = "initialize" | "argv";

/**
 * Chooses how the selected Claude CLI receives MCP servers; tests may inject a fake.
 * `signal` aborts when session start no longer needs the answer.
 */
export type ClaudeMcpDeliveryProbe = (
  binary: string,
  environment?: Readonly<Record<string, string | undefined>>,
  signal?: AbortSignal,
) => Promise<ClaudeMcpDelivery>;

export async function claudeMcpDelivery(
  binary: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
  signal?: AbortSignal,
  probe: (
    command: string,
    args: string[],
    options: ExecFileOptionsWithStringEncoding,
  ) => Promise<{ stdout: string }> = exec,
): Promise<ClaudeMcpDelivery> {
  // Probe the selected CLI, not an earlier installation at the same path. Never pass model credentials.
  try {
    const result = await probe(binary, ["--version"], {
      encoding: "utf8",
      timeout: 3000,
      maxBuffer: 4096,
      windowsHide: true,
      ...(signal ? { signal } : {}),
      env: {
        PATH: environment.PATH,
        HOME: environment.HOME,
        SystemRoot: environment.SystemRoot,
        USERPROFILE: environment.USERPROFILE,
      },
    });
    const match = /^(\d+)\.(\d+)\.(\d+)(?: \(Claude Code\))?$/.exec(result.stdout.trim());
    if (match) {
      const major = Number(match[1]),
        minor = Number(match[2]),
        patch = Number(match[3]);
      if (major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= 326))))
        return "initialize";
    }
  } catch {
    /* Older wrappers may not support --version. */
  }
  return "argv";
}
