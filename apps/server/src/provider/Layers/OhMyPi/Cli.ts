import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { promisify } from "node:util";

export const DEFAULT_OH_MY_PI_BINARY_PATH = "omp";

export function ohMyPiEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(?:PI_|BIGBUD_|T3CODE_|ELECTRON_RUN_AS_NODE$)/i.test(key),
    ),
  );
}

export async function getOhMyPiVersion(binaryPath: string): Promise<string> {
  const { stdout } = await promisify(execFile)(
    binaryPath.trim() || DEFAULT_OH_MY_PI_BINARY_PATH,
    ["--version"],
    {
      cwd: tmpdir(),
      env: ohMyPiEnv(),
      timeout: 5000,
      killSignal: "SIGKILL",
      maxBuffer: 8192,
      windowsHide: true,
    },
  );
  const version = /^omp\/(\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)$/u.exec(stdout.trim())?.[1];
  if (!version) throw new Error("Unrecognized oh-my-pi CLI version");
  return version;
}
