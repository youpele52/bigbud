import { Effect } from "effect";
import * as Schema from "effect/Schema";

export const MOMENTS_MODES = ["on", "still", "off"] as const;
export const DEFAULT_MOMENTS_MODE = "on";

/** Home moments: animated (`on`), still variant only (`still`) or hidden with no feed fetching (`off`). */
export const MomentsMode = Schema.Literals(MOMENTS_MODES);
export type MomentsMode = typeof MomentsMode.Type;

/** `ServerSettings.moments`, followed by desktop and every mobile-web client of the server. */
export const MomentsModeSetting = MomentsMode.pipe(
  Schema.withDecodingDefault(Effect.sync((): MomentsMode => DEFAULT_MOMENTS_MODE)),
);
