/**
 * Framework-free HTML for one moment (Astro marketing pages): the same layer
 * and banner structure as `./react`, styled by `./presets.css`. Every text and
 * attribute value is escaped; the host passes an already allowlisted link.
 */
import type { Moment } from "@bigbud/contracts/moments/feed";

import {
  MOMENT_CLASS,
  momentEffectVars,
  momentLayerAttributes,
  momentParticleVars,
  resolveMomentVisual,
  type MomentLayerState,
} from "./model";

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeMomentHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ESCAPES[character]!);
}

const styleAttribute = (vars: Record<string, string>): string =>
  escapeMomentHtml(
    Object.entries(vars)
      .map(([name, value]) => `${name}:${value}`)
      .join(";"),
  );

const dataAttributes = (attributes: Record<string, string>): string =>
  Object.entries(attributes)
    .map(([name, value]) => ` ${name}="${escapeMomentHtml(value)}"`)
    .join("");

export interface RenderMomentMarkupOptions extends MomentLayerState {
  /** An allowlisted `url` CTA (see `resolveMomentCta` in `@bigbud/shared/moments/cta`). */
  readonly link?: { readonly label: string; readonly href: string } | undefined;
}

export function renderMomentLayerMarkup(moment: Moment, state: MomentLayerState = {}): string {
  const { effect, ornament } = resolveMomentVisual(moment);
  if (!effect && !ornament) return "";
  const effectHtml = effect
    ? `<div class="${MOMENT_CLASS.effect} ${MOMENT_CLASS.effect}--${effect.preset}" data-moment-intensity="${effect.intensity}" style="${styleAttribute(momentEffectVars(effect))}">${effect.particles
        .map(
          (particle) =>
            `<span class="${MOMENT_CLASS.particle}" style="${styleAttribute(momentParticleVars(particle))}"></span>`,
        )
        .join("")}</div>`
    : "";
  const ornamentHtml = ornament
    ? `<span class="${MOMENT_CLASS.ornament} ${MOMENT_CLASS.ornament}--${ornament}"></span>`
    : "";
  return `<div aria-hidden="true" class="${MOMENT_CLASS.layer}" data-moment-layer="${escapeMomentHtml(moment.id)}"${dataAttributes(momentLayerAttributes(state))}>${effectHtml}${ornamentHtml}</div>`;
}

export function renderMomentBannerMarkup(
  moment: Moment,
  link?: RenderMomentMarkupOptions["link"],
): string {
  const title = escapeMomentHtml(moment.message.title);
  const body = moment.message.body
    ? `<p class="${MOMENT_CLASS.body}">${escapeMomentHtml(moment.message.body)}</p>`
    : "";
  const action = link
    ? `<div class="${MOMENT_CLASS.actions}"><a class="bigbud-moment-link" href="${escapeMomentHtml(link.href)}" rel="noopener noreferrer">${escapeMomentHtml(link.label)}</a></div>`
    : "";
  return `<section aria-label="${title}" class="${MOMENT_CLASS.banner}" data-moment-banner="${escapeMomentHtml(moment.id)}"><p class="${MOMENT_CLASS.title}">${title}</p>${body}${action}</section>`;
}

/** Layer and banner for one moment, for a positioned container next to the logo. */
export function renderMomentMarkup(
  moment: Moment,
  options: RenderMomentMarkupOptions = {},
): string {
  return renderMomentLayerMarkup(moment, options) + renderMomentBannerMarkup(moment, options.link);
}
