/**
 * Per-moment rules, mirroring `crates/bigbud-moments/src/validate/moment.rs`.
 * Text lengths count Unicode code points (Rust `chars().count()`).
 */
import type {
  Moment,
  MomentAudience,
  MomentCta,
  MomentEffect,
} from "@bigbud/contracts/moments/feed";
import { MOMENT_HEX_COLOR_PATTERN } from "@bigbud/contracts/moments/feed";

import { isAllowedMomentUrl, isMomentSettingsRoute } from "./cta";
import { parseMomentSemver, compareMomentSemver } from "./semver";
import { parseMomentBound } from "./time";
import { MOMENTS_LIMITS as L } from "./validate.limits";

export interface MomentsFeedIssue {
  readonly path: string;
  readonly message: string;
}

export interface MomentRules {
  /** Built-in moments must end (`window.to`). */
  readonly requireWindowEnd: boolean;
}

type Push = (path: string, message: string) => void;

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CHANNEL = /^[a-z0-9-]+$/;
const LOCALE = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;
const BLANK = /^[\t\n\f\r ]*$/;

export const isValidMomentId = (id: string): boolean => id.length <= L.maxIdChars && ID.test(id);

const charCount = (value: string): number => [...value].length;

function checkText(push: Push, path: string, value: string, max: number): void {
  if (BLANK.test(value)) push(path, "must not be empty");
  else if (charCount(value) > max) push(path, `must be at most ${max} characters`);
}

const isChannel = (value: string) => value.length <= L.maxAudienceTokenChars && CHANNEL.test(value);
const isLocale = (value: string) => value.length <= L.maxAudienceTokenChars && LOCALE.test(value);

function checkList<T>(
  push: Push,
  path: string,
  list: readonly T[] | undefined,
  valid: (item: T) => boolean,
): void {
  if (list === undefined) return;
  if (list.length === 0 || list.length > L.maxAudienceItems) {
    push(path, `must list 1 to ${L.maxAudienceItems} entries`);
  }
  list.forEach((item, index) => {
    if (!valid(item)) push(`${path}[${index}]`, "is not a valid entry");
  });
}

function checkAudience(push: Push, path: string, audience: MomentAudience): void {
  checkList(push, `${path}.channels`, audience.channels, isChannel);
  checkList(push, `${path}.platforms`, audience.platforms, () => true);
  checkList(push, `${path}.locales`, audience.locales, isLocale);
  const parse = (field: string, raw: string | undefined) => {
    if (raw === undefined) return undefined;
    const parsed = parseMomentSemver(raw);
    if (!parsed) push(`${path}.${field}`, "must be a semantic version");
    return parsed;
  };
  const min = parse("minVersion", audience.minVersion);
  const max = parse("maxVersion", audience.maxVersion);
  if (min && max && compareMomentSemver(min, max) > 0) {
    push(`${path}.minVersion`, "must not be above maxVersion");
  }
}

function checkCta(push: Push, path: string, cta: MomentCta): void {
  checkText(push, `${path}.label`, cta.label, L.maxCtaLabelChars);
  const action = cta.action as { type: string; route?: string; text?: string; href?: string };
  const at = `${path}.action`;
  if (action.type === "settings") {
    if (!isMomentSettingsRoute(action.route ?? ""))
      push(`${at}.route`, "must be a /settings route");
  } else if (action.type === "prefill") {
    checkText(push, `${at}.text`, action.text ?? "", L.maxPrefillChars);
  } else if (action.type === "url" && !isAllowedMomentUrl(action.href ?? "")) {
    push(`${at}.href`, "is not an allowed link");
  }
}

function checkEffect(push: Push, path: string, effect: MomentEffect): void {
  const palette = effect.palette;
  if (palette === undefined) return;
  if (palette.length === 0 || palette.length > L.maxPaletteColors) {
    push(`${path}.palette`, `must list 1 to ${L.maxPaletteColors} colors`);
  }
  palette.forEach((color, index) => {
    if (!MOMENT_HEX_COLOR_PATTERN.test(color))
      push(`${path}.palette[${index}]`, "must be a #rrggbb color");
  });
}

function checkWindow(push: Push, path: string, moment: Moment, rules: MomentRules): void {
  const { window } = moment;
  const from = parseMomentBound(window.from, window.timezone);
  if (from === undefined) push(`${path}.from`, `is not a valid ${window.timezone} time`);
  if (window.to === undefined) {
    if (rules.requireWindowEnd) push(`${path}.to`, "is required for built-in moments");
    return;
  }
  const to = parseMomentBound(window.to, window.timezone);
  if (to === undefined) push(`${path}.to`, `is not a valid ${window.timezone} time`);
  else if (from !== undefined && from >= to) push(`${path}.to`, "must be after from");
}

/** Checks one moment, reporting issues under `path`. Presets and actions may be unknown. */
export function checkMoment(push: Push, path: string, moment: Moment, rules: MomentRules): void {
  if (!isValidMomentId(moment.id)) {
    push(`${path}.id`, "must be lowercase kebab case, at most 64 characters");
  }
  if (moment.weight !== undefined && (moment.weight < L.minWeight || moment.weight > L.maxWeight)) {
    push(`${path}.weight`, `must be ${L.minWeight} to ${L.maxWeight}`);
  }
  checkWindow(push, `${path}.window`, moment, rules);
  if (moment.audience) checkAudience(push, `${path}.audience`, moment.audience);
  checkText(push, `${path}.message.title`, moment.message.title, L.maxTitleChars);
  if (moment.message.body !== undefined) {
    checkText(push, `${path}.message.body`, moment.message.body, L.maxBodyChars);
  }
  if (moment.cta) checkCta(push, `${path}.cta`, moment.cta);
  if (moment.effect) checkEffect(push, `${path}.effect`, moment.effect);
}
