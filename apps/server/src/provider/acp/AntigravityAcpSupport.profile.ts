/**
 * Prepares bigbud's private Antigravity profile (plan D2) and its global skills link (D7).
 *
 * Adapted from upstream t3code `antigravityAuthSupport.ts` (profile creation) and
 * `Drivers/AntigravitySkills.ts` (`skills.json`). bigbud does not force file token storage
 * (D3(a)), links none of the user's rules or MCP config, and never writes under `~/.gemini`:
 * `skills.json` only names the user's global skill folders so agy can read them (G12).
 *
 * @module AntigravityAcpSupport.profile
 */
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { Effect, FileSystem, Path } from "effect";
import * as EffectAcpErrors from "effect-acp/errors";

import { ANTIGRAVITY_APP_DATA_DIR } from "./AntigravityAcpSupport.env.ts";

const PROFILE_MODE = 0o700;
const SETTINGS_MODE = 0o600;

/** The user's global skill roots agy reads (Phase 0 G12); project roots load unchanged. */
export function antigravityGlobalSkillRoots(userHome: string): ReadonlyArray<string> {
  return [
    NodePath.join(userHome, ".gemini", "config", "skills"),
    NodePath.join(userHome, ".gemini", "antigravity-cli", "skills"),
  ];
}

/** The shape agy 1.6.1 accepted in `<profile>/config/skills.json` (G12). */
export function buildAntigravitySkillsConfig(roots: ReadonlyArray<string>): {
  readonly entries: ReadonlyArray<{ readonly path: string }>;
} {
  return { entries: roots.map((path) => ({ path })) };
}

export interface PrepareAntigravityProfileInput {
  readonly profileDirectory: string;
  /** Defaults to `os.homedir()`. */
  readonly userHome?: string;
  readonly platform?: NodeJS.Platform;
}

export interface PreparedAntigravityProfile {
  readonly profileDirectory: string;
  /** The global skill roots written to `skills.json`: only those that exist. */
  readonly skillRoots: ReadonlyArray<string>;
}

const profileError = (detail: string) =>
  new EffectAcpErrors.AcpTransportError({ detail, cause: undefined });

/**
 * Creates the profile, `antigravity-acp/` and `config/` with mode 0700, writes
 * `antigravity-acp/settings.json` as `{auth:{type:"oauth-personal"}}`, and rewrites
 * `config/skills.json` on every call so a moved home directory is picked up.
 */
export const prepareAntigravityProfile = Effect.fn("prepareAntigravityProfile")(function* (
  input: PrepareAntigravityProfileInput,
): Effect.fn.Return<
  PreparedAntigravityProfile,
  EffectAcpErrors.AcpTransportError,
  FileSystem.FileSystem | Path.Path
> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = input.platform ?? process.platform;
  const userHome = input.userHome ?? NodeOS.homedir();
  const profileDirectory = path.resolve(input.profileDirectory);
  const userGemini = path.resolve(userHome, ".gemini");
  const relative = path.relative(userGemini, profileDirectory);
  if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
    return yield* profileError("The Antigravity profile must not be inside the user's ~/.gemini.");
  }

  const appData = path.join(profileDirectory, ANTIGRAVITY_APP_DATA_DIR);
  const config = path.join(profileDirectory, "config");
  for (const directory of [profileDirectory, appData, config]) {
    yield* fs
      .makeDirectory(directory, { recursive: true, mode: PROFILE_MODE })
      .pipe(
        Effect.mapError(() =>
          profileError("The Antigravity profile directory could not be created."),
        ),
      );
    if (platform !== "win32") {
      yield* fs
        .chmod(directory, PROFILE_MODE)
        .pipe(
          Effect.mapError(() =>
            profileError("The Antigravity profile directory permissions could not be set."),
          ),
        );
    }
  }

  yield* fs
    .writeFileString(
      path.join(appData, "settings.json"),
      `${JSON.stringify({ auth: { type: "oauth-personal" } })}\n`,
      { mode: SETTINGS_MODE },
    )
    .pipe(
      Effect.mapError(() => profileError("The Antigravity profile settings could not be written.")),
    );

  const candidates = antigravityGlobalSkillRoots(path.resolve(userHome));
  const skillRoots: Array<string> = [];
  for (const root of candidates) {
    const info = yield* fs.stat(root).pipe(Effect.option);
    if (info._tag === "Some" && info.value.type === "Directory") skillRoots.push(root);
  }
  yield* fs
    .writeFileString(
      path.join(config, "skills.json"),
      `${JSON.stringify(buildAntigravitySkillsConfig(skillRoots))}\n`,
      { mode: SETTINGS_MODE },
    )
    .pipe(
      Effect.mapError(() => profileError("The Antigravity skills config could not be written.")),
    );

  return { profileDirectory, skillRoots };
});
