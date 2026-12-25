import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MobileMessages } from "./MobileMessages";
import { MobileMoment } from "./MobileMoment";

const newYear = {
  id: "new-year-2027",
  slot: "home" as const,
  window: { from: "2026-12-31T00:00:00", to: "2027-01-02T23:59:59", timezone: "local" as const },
  message: { title: "Happy New Year!" },
  cta: { label: "See what's new", action: { type: "whatsNew" as const } },
  effect: { preset: "confetti-burst", intensity: "low" as const },
  ornament: { preset: "party-hat", anchor: "logo" as const },
};

const render = (props: Partial<Parameters<typeof MobileMessages>[0]>) =>
  renderToStaticMarkup(
    <MobileMessages
      messages={[]}
      cwd={undefined}
      showEmptyState
      moment={<MobileMoment moment={newYear} still={false} />}
      {...props}
    />,
  );

describe("mobile empty thread moment", () => {
  it("renders the moment with the greeting, faded while the composer has text", () => {
    const html = render({ greeting: "What shall we build?", momentFaded: true });
    expect(html).toContain("Happy New Year!");
    expect(html).toContain('data-moment-faded="true"');
    expect(html).toContain("bigbud-moment-effect--confetti-burst");
    // The desktop-only What's New CTA is hidden on mobile web.
    expect(html).not.toContain("See what&#x27;s new");
    expect(html).not.toContain("See what's new");
  });

  it("renders no moment without a greeting and no fade without composer text", () => {
    expect(render({ greeting: null })).not.toContain("Happy New Year!");
    expect(render({ greeting: "Hi" })).not.toContain("data-moment-faded");
  });

  it("renders the still variant for Still only", () => {
    const html = renderToStaticMarkup(<MobileMoment moment={newYear} still />);
    expect(html).toContain('data-moment-still="true"');
  });
});
