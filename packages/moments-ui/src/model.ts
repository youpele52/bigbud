/**
 * Framework-free moment visuals shared by `./react` and `./dom`: which built-in
 * presets apply, their particles (deterministic per moment, capped at
 * {@link MOMENT_PARTICLE_BUDGET}) and the data attributes the preset CSS reads.
 * Unknown presets resolve to nothing, so a newer feed degrades to message only.
 */
import {
  isKnownMomentEffectPreset,
  isKnownMomentOrnamentPreset,
  MOMENT_HEX_COLOR_PATTERN,
  type KnownMomentEffectPreset,
  type KnownMomentOrnamentPreset,
  type Moment,
} from "@bigbud/contracts/moments/feed";

/** Hard cap on animated elements per moment, whatever the intensity. */
export const MOMENT_PARTICLE_BUDGET = 80;

export const MOMENT_CLASS = {
  layer: "bigbud-moment-layer",
  effect: "bigbud-moment-effect",
  particle: "bigbud-moment-particle",
  ornament: "bigbud-moment-ornament",
  banner: "bigbud-moment-banner",
  title: "bigbud-moment-title",
  body: "bigbud-moment-body",
  actions: "bigbud-moment-actions",
} as const;

const DEFAULT_PALETTE: Readonly<Record<KnownMomentEffectPreset, readonly string[]>> = {
  snow: ["#f8fafc", "#e2e8f0"],
  "confetti-burst": ["#f472b6", "#facc15", "#60a5fa", "#34d399"],
  glow: ["#a78bfa"],
  shimmer: ["#e2e8f0"],
  sparkle: ["#fde68a", "#f8fafc"],
};

/** Particles per intensity; presets drawn as one element use none. */
const PARTICLE_COUNTS: Readonly<
  Record<KnownMomentEffectPreset, { readonly low: number; readonly medium: number }>
> = {
  snow: { low: 16, medium: 28 },
  "confetti-burst": { low: 18, medium: 30 },
  glow: { low: 0, medium: 0 },
  shimmer: { low: 0, medium: 0 },
  sparkle: { low: 7, medium: 12 },
};

export interface MomentParticle {
  /** Horizontal position, percent of the layer. */
  readonly x: number;
  /** Vertical position used by the still variant, percent of the layer. */
  readonly y: number;
  readonly size: number;
  readonly duration: number;
  readonly delay: number;
  /** Burst travel in px (confetti) or drift (snow). */
  readonly dx: number;
  readonly dy: number;
  readonly rotate: number;
  readonly color: string;
}

export interface MomentEffectVisual {
  readonly preset: KnownMomentEffectPreset;
  readonly intensity: "low" | "medium";
  readonly colors: readonly string[];
  readonly particles: readonly MomentParticle[];
}

export interface MomentVisual {
  readonly effect?: MomentEffectVisual;
  readonly ornament?: KnownMomentOrnamentPreset;
}

/** Deterministic `[0, 1)` sequence, so a moment looks the same on every render. */
function seededRandom(seed: string): () => number {
  let state = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    state = Math.imul(state ^ seed.charCodeAt(index), 16777619);
  }
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const round = (value: number): number => Math.round(value * 100) / 100;

function particleFor(
  preset: KnownMomentEffectPreset,
  random: () => number,
  color: string,
): MomentParticle {
  const angle = random() * Math.PI * 2;
  const distance = 70 + random() * 110;
  switch (preset) {
    case "snow":
      return {
        x: round(random() * 100),
        y: round(8 + random() * 84),
        size: round(2 + random() * 2.5),
        duration: round(9 + random() * 8),
        delay: round(-random() * 16),
        dx: round(-12 + random() * 24),
        dy: 0,
        rotate: 0,
        color,
      };
    case "confetti-burst":
      return {
        x: 50,
        y: 50,
        size: round(4 + random() * 3),
        duration: round(1.4 + random() * 0.8),
        delay: round(random() * 0.25),
        dx: round(Math.cos(angle) * distance),
        dy: round(Math.sin(angle) * distance * 0.7),
        rotate: round(-200 + random() * 400),
        color,
      };
    default:
      return {
        x: round(50 + Math.cos(angle) * (14 + random() * 22)),
        y: round(50 + Math.sin(angle) * (12 + random() * 20)),
        size: round(6 + random() * 6),
        duration: round(2.4 + random() * 2),
        delay: round(-random() * 4),
        dx: 0,
        dy: 0,
        rotate: 0,
        color,
      };
  }
}

/** Only `#rrggbb` colors, as the validator requires (at most four); anything else falls back to the preset palette. */
export function momentPalette(
  preset: KnownMomentEffectPreset,
  palette: readonly string[] | undefined,
): readonly string[] {
  const valid = (palette ?? []).filter((color) => MOMENT_HEX_COLOR_PATTERN.test(color)).slice(0, 4);
  return valid.length > 0 ? valid : DEFAULT_PALETTE[preset];
}

export function resolveMomentVisual(moment: Moment): MomentVisual {
  const effect = moment.effect;
  const ornament =
    moment.ornament && isKnownMomentOrnamentPreset(moment.ornament.preset)
      ? moment.ornament.preset
      : undefined;
  if (!effect || !isKnownMomentEffectPreset(effect.preset)) {
    return ornament ? { ornament } : {};
  }
  const preset = effect.preset;
  const colors = momentPalette(preset, effect.palette);
  const count = Math.min(PARTICLE_COUNTS[preset][effect.intensity], MOMENT_PARTICLE_BUDGET);
  const random = seededRandom(`${moment.id}:${preset}`);
  const particles = Array.from({ length: count }, (_, index) =>
    particleFor(preset, random, colors[index % colors.length]!),
  );
  const visual: MomentEffectVisual = { preset, intensity: effect.intensity, colors, particles };
  return ornament ? { effect: visual, ornament } : { effect: visual };
}

/** CSS custom properties for one particle, read by the preset stylesheets. */
export function momentParticleVars(particle: MomentParticle): Record<string, string> {
  return {
    "--moment-x": `${particle.x}%`,
    "--moment-y": `${particle.y}%`,
    "--moment-size": `${particle.size}px`,
    "--moment-duration": `${particle.duration}s`,
    "--moment-delay": `${particle.delay}s`,
    "--moment-dx": `${particle.dx}px`,
    "--moment-dy": `${particle.dy}px`,
    "--moment-rotate": `${particle.rotate}deg`,
    "--moment-color": particle.color,
  };
}

/** CSS custom properties for the effect container (single-element presets read the first color). */
export function momentEffectVars(effect: MomentEffectVisual): Record<string, string> {
  return { "--moment-color": effect.colors[0]! };
}

export interface MomentLayerState {
  /** "Still only": the still variant regardless of OS motion settings. */
  readonly still?: boolean | undefined;
  /** Document hidden: every animation pauses. */
  readonly paused?: boolean | undefined;
  /** The user is typing: effect and ornament fade out. */
  readonly faded?: boolean | undefined;
}

/** Data attributes the preset CSS reads; `false` states are omitted. */
export function momentLayerAttributes(state: MomentLayerState): Record<string, string> {
  const attributes: Record<string, string> = {};
  if (state.still) attributes["data-moment-still"] = "true";
  if (state.paused) attributes["data-moment-paused"] = "true";
  if (state.faded) attributes["data-moment-faded"] = "true";
  return attributes;
}
