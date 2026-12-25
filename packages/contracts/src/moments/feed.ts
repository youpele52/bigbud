/**
 * Home moments feed shape (schema version 1).
 *
 * Mirrors the Rust serde model in `crates/bigbud-moments/src/model.rs`, which
 * is the source of truth. This schema checks shape only; limits, the link
 * allowlist and time formats are checked by `@bigbud/shared/moments/validate`
 * (mirroring the Rust validator). Unknown object keys are stripped, so later
 * additions (for example a `signature`) stay backward compatible. Effect and
 * ornament presets accept any string and CTA actions accept any unknown
 * `type`, so an older app degrades (message only, CTA hidden) instead of
 * rejecting a newer feed. Optional keys must be absent, never `null`.
 */
import * as Schema from "effect/Schema";

export const MOMENTS_SCHEMA_VERSION = 1;

export const MOMENT_PLATFORMS = ["desktop", "mobileWeb", "marketing", "mobileApp"] as const;
export const MOMENT_EFFECT_PRESETS = [
  "snow",
  "confetti-burst",
  "glow",
  "shimmer",
  "sparkle",
] as const;
export const MOMENT_ORNAMENT_PRESETS = ["santa-hat", "party-hat", "sparkle-badge"] as const;
export const MOMENT_CTA_ACTION_TYPES = ["whatsNew", "settings", "prefill", "url"] as const;

export type KnownMomentEffectPreset = (typeof MOMENT_EFFECT_PRESETS)[number];
export type KnownMomentOrnamentPreset = (typeof MOMENT_ORNAMENT_PRESETS)[number];
export type KnownMomentCtaActionType = (typeof MOMENT_CTA_ACTION_TYPES)[number];

export const isKnownMomentEffectPreset = (preset: string): preset is KnownMomentEffectPreset =>
  (MOMENT_EFFECT_PRESETS as readonly string[]).includes(preset);
export const isKnownMomentOrnamentPreset = (preset: string): preset is KnownMomentOrnamentPreset =>
  (MOMENT_ORNAMENT_PRESETS as readonly string[]).includes(preset);
/** Effect palette colors: `#rrggbb` only (the Rust validator's rule). */
export const MOMENT_HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

const isKnownMomentCtaActionType = (type: string): boolean =>
  (MOMENT_CTA_ACTION_TYPES as readonly string[]).includes(type);

export const MomentPlatform = Schema.Literals(MOMENT_PLATFORMS);
export type MomentPlatform = typeof MomentPlatform.Type;
export const MomentHemisphere = Schema.Literals(["north", "south"]);
export type MomentHemisphere = typeof MomentHemisphere.Type;
export const MomentTimezone = Schema.Literals(["local", "utc"]);
export type MomentTimezone = typeof MomentTimezone.Type;

export const MomentWindow = Schema.Struct({
  from: Schema.String,
  to: Schema.optionalKey(Schema.String),
  timezone: MomentTimezone,
});
export type MomentWindow = typeof MomentWindow.Type;

export const MomentAudience = Schema.Struct({
  channels: Schema.optionalKey(Schema.Array(Schema.String)),
  platforms: Schema.optionalKey(Schema.Array(MomentPlatform)),
  minVersion: Schema.optionalKey(Schema.String),
  maxVersion: Schema.optionalKey(Schema.String),
  locales: Schema.optionalKey(Schema.Array(Schema.String)),
  hemisphere: Schema.optionalKey(MomentHemisphere),
});
export type MomentAudience = typeof MomentAudience.Type;

export const MomentMessage = Schema.Struct({
  title: Schema.String,
  body: Schema.optionalKey(Schema.String),
});
export type MomentMessage = typeof MomentMessage.Type;

export const MomentWhatsNewAction = Schema.Struct({ type: Schema.Literal("whatsNew") });
export const MomentSettingsAction = Schema.Struct({
  type: Schema.Literal("settings"),
  route: Schema.String,
});
export const MomentPrefillAction = Schema.Struct({
  type: Schema.Literal("prefill"),
  text: Schema.String,
});
export const MomentUrlAction = Schema.Struct({ type: Schema.Literal("url"), href: Schema.String });
/** An action this version does not know (Rust `CtaAction::Unknown`); clients hide the CTA. */
export const MomentUnknownAction = Schema.Struct({
  type: Schema.String.check(Schema.makeFilter((type) => !isKnownMomentCtaActionType(type))),
});
export const MomentCtaAction = Schema.Union([
  MomentWhatsNewAction,
  MomentSettingsAction,
  MomentPrefillAction,
  MomentUrlAction,
  MomentUnknownAction,
]);
export type MomentCtaAction = typeof MomentCtaAction.Type;

export const MomentCta = Schema.Struct({ label: Schema.String, action: MomentCtaAction });
export type MomentCta = typeof MomentCta.Type;

export const MomentEffect = Schema.Struct({
  /** One of `MOMENT_EFFECT_PRESETS`; unknown names render message only. */
  preset: Schema.String,
  intensity: Schema.Literals(["low", "medium"]),
  palette: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type MomentEffect = typeof MomentEffect.Type;

export const MomentOrnament = Schema.Struct({
  /** One of `MOMENT_ORNAMENT_PRESETS`; unknown names render message only. */
  preset: Schema.String,
  anchor: Schema.Literal("logo"),
});
export type MomentOrnament = typeof MomentOrnament.Type;

export const Moment = Schema.Struct({
  id: Schema.String,
  weight: Schema.optionalKey(Schema.Int),
  slot: Schema.Literal("home"),
  window: MomentWindow,
  audience: Schema.optionalKey(MomentAudience),
  message: MomentMessage,
  cta: Schema.optionalKey(MomentCta),
  effect: Schema.optionalKey(MomentEffect),
  ornament: Schema.optionalKey(MomentOrnament),
});
export type Moment = typeof Moment.Type;

export const MomentsFeed = Schema.Struct({
  schemaVersion: Schema.Number,
  generatedAt: Schema.String,
  moments: Schema.Array(Moment),
  retiredIds: Schema.Array(Schema.String),
});
export type MomentsFeed = typeof MomentsFeed.Type;
