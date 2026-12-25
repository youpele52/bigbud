import { describe, expect, it } from "vitest";

import { escapeMomentHtml, renderMomentLayerMarkup, renderMomentMarkup } from "./dom";
import { withMoment } from "./moments.test.fixtures";

describe("renderMomentMarkup", () => {
  it("renders the layer, banner and an escaped allowlisted link", () => {
    const html = renderMomentMarkup(
      withMoment({ message: { title: `<b>"Hi"</b> & bye`, body: "<script>x</script>" } }),
      { still: true, link: { label: "Visit <site>", href: 'https://bigbud.app/?a="b"' } },
    );
    expect(html).toContain('class="bigbud-moment-layer"');
    expect(html).toContain('data-moment-still="true"');
    expect(html).toContain("bigbud-moment-effect--confetti-burst");
    expect(html).toContain("bigbud-moment-ornament--party-hat");
    expect(html).toContain("&lt;b&gt;&quot;Hi&quot;&lt;/b&gt; &amp; bye");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).toContain('href="https://bigbud.app/?a=&quot;b&quot;"');
    expect(html).not.toContain("<script>");
  });

  it("renders no layer for unknown presets and no link without one", () => {
    const moment = withMoment({ effect: { preset: "lasers", intensity: "low" } });
    delete (moment as { ornament?: unknown }).ornament;
    expect(renderMomentLayerMarkup(moment)).toBe("");
    expect(renderMomentMarkup(moment)).not.toContain("<a ");
  });

  it("escapes every HTML-significant character", () => {
    expect(escapeMomentHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
  });
});
