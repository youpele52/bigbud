import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { CollapsedStrip, CollapseToggleButton } from "./CollapsedStrip";

describe("CollapsedStrip", () => {
  it("renders an expand chevron, the vertical label and the count", () => {
    const markup = renderToStaticMarkup(
      <CollapsedStrip label="Todo" count={3} onExpand={vi.fn()} />,
    );

    expect(markup).toContain('aria-label="Expand Todo"');
    expect(markup).toContain("[writing-mode:vertical-rl]");
    expect(markup).toContain(">Todo<");
    expect(markup).toContain(">3<");
  });

  it("merges custom class names onto the strip", () => {
    const markup = renderToStaticMarkup(
      <CollapsedStrip label="Notes" count={0} onExpand={vi.fn()} className="rounded-none" />,
    );

    expect(markup).toContain("rounded-none");
  });

  it("renders a collapse chevron for expanded headers", () => {
    const markup = renderToStaticMarkup(<CollapseToggleButton label="Notes" onToggle={vi.fn()} />);

    expect(markup).toContain('aria-label="Collapse Notes"');
  });
});
