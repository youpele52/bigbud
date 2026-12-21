import type { ServerProvider } from "@bigbud/contracts";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Option, Schema } from "effect";
import { ServerConfig } from "../startup/config.ts";
import { discoveredModeGroups, ModeListings } from "./providerModeDiscovery.ts";

const Cache = Schema.Struct({
  version: Schema.Literal(1),
  identity: Schema.String,
  cli: Schema.NullOr(Schema.String),
  listings: ModeListings,
});
const limit = 256 * 1024;

export async function cacheProviderModes(
  stateDir: string,
  settings: unknown,
  snapshot: ServerProvider,
): Promise<ServerProvider> {
  const { provider, version: cli, modeGroups } = snapshot;
  if (
    !snapshot.enabled ||
    !["codex", "cursor", "devin", "antigravity", "muse", "opencodeV2"].includes(provider)
  )
    return snapshot;
  const identity = createHash("sha256").update(JSON.stringify(settings)).digest("hex");
  const directory = join(stateDir, "provider-modes");
  const file = join(directory, `${provider}.json`);
  const live = modeGroups?.filter((group) => group.source === "live") ?? [];
  if (live.length) {
    const listings = Object.fromEntries(
      live.map((group) => [
        group.id,
        group.options.map((option) => ({
          id: option.id,
          label: option.label,
          description: option.description,
          allowed: option.available,
          current: option.isDefault,
        })),
      ]),
    );
    const data = JSON.stringify({ version: 1, identity, cli, listings });
    if (Buffer.byteLength(data) > limit) return snapshot;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temp = `${file}.${randomUUID()}`;
    try {
      await writeFile(temp, data, { mode: 0o600, flag: "wx" });
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
    return snapshot;
  }
  if ((await stat(file)).size > limit) return snapshot;
  const cached: unknown = JSON.parse(await readFile(file, "utf8"));
  if (!Schema.is(Cache)(cached) || cached.identity !== identity || (cli && cached.cli !== cli))
    return snapshot;
  return { ...snapshot, modeGroups: discoveredModeGroups(provider, cached.listings, "cache") };
}

/** Optional in tests and non-host runtimes. Storage failures never block provider startup. */
export const withModeCache = Effect.fn("withModeCache")(function* (
  settings: unknown,
  snapshot: ServerProvider,
) {
  const config = yield* Effect.serviceOption(ServerConfig);
  if (Option.isNone(config)) return snapshot;
  return yield* Effect.tryPromise(() =>
    cacheProviderModes(config.value.stateDir, settings, snapshot),
  ).pipe(Effect.orElseSucceed(() => snapshot));
});
