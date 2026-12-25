import { describe, expect, it } from "vitest";

import {
  isAllowedMomentUrl,
  isMomentSettingsRoute,
  resolveMomentCta,
  type MomentSurface,
} from "./cta";

// Same cases as crates/bigbud-moments/src/validate/url.tests.rs.
const ALLOWED = [
  "https://bigbud.app",
  "https://bigbud.app/",
  "https://www.bigbud.app/download?from=moment#top",
  "https://BIGBUD.app/changelog",
  "https://github.com/youpele52/bigbud",
  "https://github.com/youpele52/bigbud/releases/tag/v0.5.0",
  "https://github.com/youpele52/bigbud?tab=readme",
];
const REJECTED = [
  "http://bigbud.app",
  "https://evil.app",
  "https://bigbud.app.evil.com",
  "https://evilbigbud.app",
  "https://bigbud.app:8443/",
  "https://user@bigbud.app/",
  "https://github.com/youpele52/bigbud-evil",
  "https://github.com/youpele52",
  "https://github.com/youpele52/bigbud/../other",
  "https://github.com/youpele52/bigbud/%2e%2e/other",
  "https://github.com/youpele52/bigbud\\..\\other",
  "https://bigbud.app/a b",
  "https://bigbüd.app",
  "javascript:alert(1)",
  "//bigbud.app",
  "",
  `https://bigbud.app/${"a".repeat(2048)}`,
];

describe("moment link allowlist", () => {
  it.each(ALLOWED)("allows %s", (href) => expect(isAllowedMomentUrl(href)).toBe(true));
  it.each(REJECTED)("rejects %s", (href) => expect(isAllowedMomentUrl(href)).toBe(false));
});

const isKnownSettingsRoute = (route: string) => route === "/settings/appearance";

describe("moment CTA matrix", () => {
  const ctas = {
    whatsNew: { label: "New", action: { type: "whatsNew" } },
    settings: { label: "Open", action: { type: "settings", route: "/settings/appearance" } },
    prefill: { label: "Try", action: { type: "prefill", text: "Explain this" } },
    url: { label: "Visit", action: { type: "url", href: "https://bigbud.app" } },
  } as const;
  const expected: Record<MomentSurface, readonly (keyof typeof ctas)[]> = {
    desktop: ["whatsNew", "settings", "prefill", "url"],
    mobileWeb: ["url"],
    marketing: ["url"],
  };

  it.each(Object.entries(expected))("shows only the allowed actions on %s", (surface, shown) => {
    for (const [type, cta] of Object.entries(ctas)) {
      const visible = resolveMomentCta(cta, surface as MomentSurface) !== undefined;
      expect([type, visible]).toEqual([type, shown.includes(type as keyof typeof ctas)]);
    }
  });

  it("hides prefill while a draft exists", () => {
    expect(resolveMomentCta(ctas.prefill, "desktop", { draftIsEmpty: false })).toBeUndefined();
    expect(resolveMomentCta(ctas.prefill, "desktop", { draftIsEmpty: true })).toEqual(ctas.prefill);
  });

  it("hides a settings CTA whose route the host does not know", () => {
    expect(resolveMomentCta(ctas.settings, "desktop", { isKnownSettingsRoute })).toEqual(
      ctas.settings,
    );
    const unknown = {
      label: "Open",
      action: { type: "settings", route: "/settings/nope" },
    } as const;
    expect(resolveMomentCta(unknown, "desktop", { isKnownSettingsRoute })).toBeUndefined();
  });

  it("hides unknown actions, missing CTAs and links outside the allowlist", () => {
    expect(resolveMomentCta({ label: "Later", action: { type: "openPanel" } }, "desktop")).toBe(
      undefined,
    );
    expect(resolveMomentCta(undefined, "desktop")).toBeUndefined();
    const evil = { label: "Go", action: { type: "url", href: "https://evil.app" } } as const;
    expect(resolveMomentCta(evil, "desktop")).toBeUndefined();
  });
});

describe("isMomentSettingsRoute", () => {
  it("accepts /settings routes and rejects anything else", () => {
    expect(isMomentSettingsRoute("/settings")).toBe(true);
    expect(isMomentSettingsRoute("/settings/appearance")).toBe(true);
    expect(isMomentSettingsRoute("/settings/Appearance")).toBe(false);
    expect(isMomentSettingsRoute("/settings/../chat")).toBe(false);
    expect(isMomentSettingsRoute("/chat")).toBe(false);
    expect(isMomentSettingsRoute(`/settings/${"a".repeat(128)}`)).toBe(false);
  });
});
