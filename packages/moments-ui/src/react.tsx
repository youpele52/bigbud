/**
 * React rendering for moments: `MomentLayer` (effect + ornament, decorative)
 * and `MomentBanner` (title, body, CTA). Unstyled structure with class hooks;
 * the preset stylesheet (`./presets.css`) positions and animates them, and
 * hosts pass their own button through `renderAction`. Moments are not
 * dismissible: they end with their window or the Moments setting.
 * Text is rendered as plain text only.
 */
import type { Moment } from "@bigbud/contracts/moments/feed";
import { useMemo, type CSSProperties, type ReactNode } from "react";

import {
  MOMENT_CLASS,
  momentEffectVars,
  momentLayerAttributes,
  momentParticleVars,
  resolveMomentVisual,
  type MomentLayerState,
} from "./model";

const join = (...names: ReadonlyArray<string | false | undefined>): string =>
  names.filter(Boolean).join(" ");

export interface MomentLayerProps extends MomentLayerState {
  readonly moment: Moment;
  readonly className?: string;
}

/** The decorative effect and logo ornament; renders nothing for unknown presets. */
export function MomentLayer({ moment, still, paused, faded, className }: MomentLayerProps) {
  const visual = useMemo(() => resolveMomentVisual(moment), [moment]);
  if (!visual.effect && !visual.ornament) return null;
  const { effect, ornament } = visual;
  return (
    <div
      aria-hidden="true"
      className={join(MOMENT_CLASS.layer, className)}
      data-moment-layer={moment.id}
      {...momentLayerAttributes({ still, paused, faded })}
    >
      {effect ? (
        <div
          className={join(MOMENT_CLASS.effect, `${MOMENT_CLASS.effect}--${effect.preset}`)}
          data-moment-intensity={effect.intensity}
          style={momentEffectVars(effect) as CSSProperties}
        >
          {effect.particles.map((particle, index) => (
            <span
              // Particles are a fixed, deterministic list per moment.
              // oxlint-disable-next-line react/no-array-index-key
              key={index}
              className={MOMENT_CLASS.particle}
              style={momentParticleVars(particle) as CSSProperties}
            />
          ))}
        </div>
      ) : null}
      {ornament ? (
        <span className={join(MOMENT_CLASS.ornament, `${MOMENT_CLASS.ornament}--${ornament}`)} />
      ) : null}
    </div>
  );
}

export interface MomentBannerClassNames {
  readonly root?: string;
  readonly title?: string;
  readonly body?: string;
  readonly actions?: string;
}

/**
 * Tailwind classes the bigbud apps (desktop web and mobile web) give the banner, matching their
 * `text-sm`/`text-xs` type scale. Hosts without Tailwind (the marketing site) style it in CSS.
 */
export const APP_MOMENT_BANNER_CLASS_NAMES = {
  root: "rounded-xl",
  title: "text-sm font-normal text-foreground/90",
  body: "text-xs text-muted-foreground",
} as const satisfies MomentBannerClassNames;

export interface MomentBannerProps<Cta extends { readonly label: string }> {
  readonly moment: Moment;
  /** The CTA this surface may show (already resolved against the CTA matrix), if any. */
  readonly cta?: Cta | undefined;
  readonly renderAction?: (cta: Cta) => ReactNode;
  readonly classNames?: MomentBannerClassNames;
}

export function MomentBanner<Cta extends { readonly label: string }>({
  moment,
  cta,
  renderAction,
  classNames,
}: MomentBannerProps<Cta>) {
  const action = cta && renderAction ? renderAction(cta) : null;
  return (
    <section
      aria-label={moment.message.title}
      className={join(MOMENT_CLASS.banner, classNames?.root)}
      data-moment-banner={moment.id}
    >
      <p className={join(MOMENT_CLASS.title, classNames?.title)}>{moment.message.title}</p>
      {moment.message.body ? (
        <p className={join(MOMENT_CLASS.body, classNames?.body)}>{moment.message.body}</p>
      ) : null}
      {action ? (
        <div className={join(MOMENT_CLASS.actions, classNames?.actions)}>{action}</div>
      ) : null}
    </section>
  );
}
