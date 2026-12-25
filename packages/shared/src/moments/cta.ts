/**
 * Moment CTA rules: the link allowlist (mirrored by
 * `crates/bigbud-moments/src/validate/url.rs`, checked against the same
 * fixtures; changing it needs an app release) and the per-surface CTA matrix.
 */
import type {
  KnownMomentCtaActionType,
  MomentCta,
  MomentPrefillAction,
  MomentSettingsAction,
  MomentUrlAction,
  MomentWhatsNewAction,
} from "@bigbud/contracts/moments/feed";

import { MOMENTS_LIMITS } from "./validate.limits";

export const MOMENT_URL_MAX_CHARS = 2048;
export const MOMENT_URL_HOSTS = ["bigbud.app", "www.bigbud.app"] as const;
export const MOMENT_URL_GITHUB_HOST = "github.com";
export const MOMENT_URL_GITHUB_REPO_PATH = "/youpele52/bigbud";

// ASCII control characters, space, backslash and anything outside ASCII.
// oxlint-disable-next-line no-control-regex
const FORBIDDEN_URL_CHAR = /[\u0000-\u0020\u007f\\]|[^\u0000-\u007f]/;

function hasDotSegment(path: string): boolean {
  return path.split("/").some((segment) => {
    const lower = segment.toLowerCase();
    return lower === "." || lower === ".." || lower.includes("%2e") || lower.includes("%2f");
  });
}

function indexOfAny(value: string, characters: string): number {
  for (let index = 0; index < value.length; index += 1) {
    if (characters.includes(value[index]!)) return index;
  }
  return value.length;
}

/**
 * Whether `href` is an allowed CTA link: `https`, no user info or port, host
 * exactly `bigbud.app`/`www.bigbud.app`, or `github.com` with a path equal to
 * or under `/youpele52/bigbud`. Parsed by hand like the Rust validator, so URL
 * normalisation can never make the two disagree; dot segments, percent-encoded
 * dots or slashes and backslashes are rejected outright.
 */
export function isAllowedMomentUrl(href: string): boolean {
  if (href.length > MOMENT_URL_MAX_CHARS || FORBIDDEN_URL_CHAR.test(href)) return false;
  if (!href.startsWith("https://")) return false;
  const rest = href.slice("https://".length);
  const authorityEnd = indexOfAny(rest, "/?#");
  const authority = rest.slice(0, authorityEnd);
  if (authority.includes("@") || authority.includes(":")) return false;
  const tail = rest.slice(authorityEnd);
  const path = tail.slice(0, indexOfAny(tail, "?#"));
  if (hasDotSegment(path)) return false;
  const host = authority.toLowerCase();
  if ((MOMENT_URL_HOSTS as readonly string[]).includes(host)) return true;
  if (host !== MOMENT_URL_GITHUB_HOST || !path.startsWith(MOMENT_URL_GITHUB_REPO_PATH)) {
    return false;
  }
  const after = path.slice(MOMENT_URL_GITHUB_REPO_PATH.length);
  return after === "" || after.startsWith("/");
}

const SETTINGS_ROUTE = /^\/settings(?:\/[a-z0-9-]+)*$/;

/** Whether `route` is a `settings` CTA route: `/settings` plus lowercase kebab segments. */
export function isMomentSettingsRoute(route: string): boolean {
  return route.length <= MOMENTS_LIMITS.maxRouteChars && SETTINGS_ROUTE.test(route);
}

/** Where a moment renders. The native app (`mobileApp`) has no CTA support in v1. */
export type MomentSurface = "desktop" | "mobileWeb" | "marketing";

/** CTA matrix (v1): which surfaces show each action. */
export const MOMENT_CTA_MATRIX: Readonly<
  Record<KnownMomentCtaActionType, readonly MomentSurface[]>
> = {
  whatsNew: ["desktop"],
  settings: ["desktop"],
  prefill: ["desktop"],
  url: ["desktop", "mobileWeb", "marketing"],
};

export type VisibleMomentCtaAction =
  | typeof MomentWhatsNewAction.Type
  | typeof MomentSettingsAction.Type
  | typeof MomentPrefillAction.Type
  | typeof MomentUrlAction.Type;

export interface VisibleMomentCta {
  readonly label: string;
  readonly action: VisibleMomentCtaAction;
}

function asKnownAction(action: MomentCta["action"]): VisibleMomentCtaAction | undefined {
  switch (action.type) {
    case "whatsNew":
    case "settings":
    case "prefill":
    case "url":
      return action as VisibleMomentCtaAction;
    default:
      return undefined;
  }
}

export interface ResolveMomentCtaOptions {
  /** Desktop `prefill` shows only while the route thread's draft is empty. */
  readonly draftIsEmpty?: boolean;
  /** Whether the host app has this settings route; a `settings` CTA to any other route hides. */
  readonly isKnownSettingsRoute?: (route: string) => boolean;
}

/**
 * The CTA to render on `surface`, or `undefined` when it must be hidden:
 * unknown action, action not in the matrix for this surface, a link outside
 * the allowlist, a settings route the host does not know, or `prefill` while a draft exists.
 */
export function resolveMomentCta(
  cta: MomentCta | undefined,
  surface: MomentSurface,
  options: ResolveMomentCtaOptions = {},
): VisibleMomentCta | undefined {
  if (!cta) return undefined;
  const action = asKnownAction(cta.action);
  if (!action || !MOMENT_CTA_MATRIX[action.type].includes(surface)) return undefined;
  if (action.type === "url" && !isAllowedMomentUrl(action.href)) return undefined;
  if (action.type === "prefill" && options.draftIsEmpty === false) return undefined;
  if (action.type === "settings" && options.isKnownSettingsRoute?.(action.route) === false) {
    return undefined;
  }
  return { label: cta.label, action };
}
