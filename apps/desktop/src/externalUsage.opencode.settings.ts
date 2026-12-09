import * as FS from "node:fs/promises";
import * as Path from "node:path";

/** Only historical/private isolated settings identify a bigbud-owned local profile. */
export async function readOwnedOpenCodeProfileRoot(
  settingsPath: string,
): Promise<string | undefined> {
  try {
    const value: unknown = JSON.parse(await FS.readFile(settingsPath, "utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const providers = (value as { providers?: unknown }).providers;
    if (typeof providers !== "object" || providers === null || Array.isArray(providers))
      return undefined;
    const settings = (providers as { opencodeV2?: unknown }).opencodeV2;
    if (typeof settings !== "object" || settings === null || Array.isArray(settings))
      return undefined;
    const config = settings as { profileRoot?: unknown; connectionMode?: unknown };
    if (
      typeof config.profileRoot !== "string" ||
      !Path.isAbsolute(config.profileRoot) ||
      config.profileRoot.length === 0 ||
      (config.connectionMode !== undefined && config.connectionMode !== "isolated")
    ) {
      return undefined;
    }
    return Path.resolve(config.profileRoot);
  } catch {
    return undefined;
  }
}
