function goToTarget(target: HTMLElement): void {
  // Match a native section jump: keyboard navigation continues at the target,
  // without adding headings to the normal tab order or demoting footnote links.
  if (target.tabIndex < 0 && !target.hasAttribute("tabindex")) target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "start" });
}

/** Resolve inside one rendered document, never against the app URL or another open pane. */
export function scrollMarkdownFragment(root: HTMLElement, href: string): void {
  let fragment: string;
  try {
    fragment = decodeURIComponent(href.slice(1));
  } catch {
    return;
  }
  if (!fragment) {
    goToTarget(root);
    return;
  }
  // GFM footnotes and their backreferences already have explicit targets.
  const explicit = root.querySelector<HTMLElement>(`[id="${CSS.escape(fragment)}"]`);
  if (explicit) {
    goToTarget(explicit);
    return;
  }
  // Compute anchors only on navigation, not on every streaming Markdown render.
  // Rendered text includes inline emphasis and code without the Markdown syntax.
  const used = new Map<string, number>();
  for (const heading of root.querySelectorAll<HTMLHeadingElement>("h1,h2,h3,h4,h5,h6")) {
    const base = (heading.textContent ?? "")
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
      .replaceAll(" ", "-");
    let slug = base;
    let count = used.get(base) ?? 0;
    while (used.has(slug)) slug = `${base}-${++count}`;
    used.set(base, count);
    used.set(slug, used.get(slug) ?? 0);
    if (slug === fragment) {
      goToTarget(heading);
      return;
    }
  }
}
