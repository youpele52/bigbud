import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MomentBanner, MomentLayer } from "./react";
import { baseMoment, withMoment } from "./moments.test.fixtures";

describe("MomentLayer", () => {
  it("renders the effect and ornament with layer state attributes", () => {
    const html = renderToStaticMarkup(<MomentLayer moment={baseMoment} paused faded />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('data-moment-paused="true"');
    expect(html).toContain('data-moment-faded="true"');
    expect(html).not.toContain("data-moment-still");
    expect(html).toContain("bigbud-moment-ornament--party-hat");
    expect(html.match(/bigbud-moment-particle/g)?.length).toBe(18);
  });

  it("renders nothing for unknown presets", () => {
    const moment = withMoment({ effect: { preset: "lasers", intensity: "low" } });
    delete (moment as { ornament?: unknown }).ornament;
    expect(renderToStaticMarkup(<MomentLayer moment={moment} />)).toBe("");
  });
});

describe("MomentBanner", () => {
  it("renders plain text and the host's action, with no dismiss button", () => {
    const html = renderToStaticMarkup(
      <MomentBanner
        moment={withMoment({ message: { title: "<i>Hi</i>" } })}
        cta={{ label: "Open" }}
        renderAction={(cta) => <button type="button">{cta.label}</button>}
      />,
    );
    expect(html).toContain("&lt;i&gt;Hi&lt;/i&gt;");
    expect(html).toContain(">Open</button>");
    expect(html).not.toContain("Dismiss");
  });

  it("omits the action without a CTA", () => {
    const html = renderToStaticMarkup(
      <MomentBanner moment={baseMoment} renderAction={() => <button type="button">x</button>} />,
    );
    expect(html).not.toContain("bigbud-moment-actions");
  });
});
