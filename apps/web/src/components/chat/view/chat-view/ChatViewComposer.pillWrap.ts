import { type RefObject, useLayoutEffect, useState } from "react";

/** Measure the same slot in both layouts. The context meter is expanded-only, so
 * the start of the persistent actions, not the leading column, defines its end. */
export function usePillWrap(
  contentRef: RefObject<HTMLDivElement | null>,
  eligible: boolean,
  hasDraft: boolean,
) {
  const [wraps, setWraps] = useState(false);
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!eligible || !content) return;
    const editor = content.querySelector<HTMLElement>("[data-lexical-editor]");
    const actions = content.querySelector<HTMLElement>("[data-pill-actions]");
    const footer = content.querySelector<HTMLElement>("[data-chat-composer-footer]");
    if (!editor || !actions || !footer) return;

    const measure = () => {
      const box = footer.getBoundingClientRect();
      if (!box.width) return;
      const style = getComputedStyle(footer);
      // Match the provider's responsive inset, size-4 icon and gap-2.5.
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      const inset = window.matchMedia("(min-width: 40rem)").matches ? 0.75 : 0.5;
      const left = parseFloat(style.paddingLeft) + (inset + 1.625) * rem;
      const width = Math.max(0, actions.getBoundingClientRect().left - box.left - left - 0.5 * rem);
      if (content.style.getPropertyValue("--pill-left") !== `${left}px`) {
        content.style.setProperty("--pill-left", `${left}px`);
      }
      if (content.style.getPropertyValue("--pill-width") !== `${width}px`) {
        content.style.setProperty("--pill-width", `${width}px`);
      }
      const paragraph = editor.firstElementChild;
      if (!hasDraft || !paragraph) {
        setWraps(false);
        return;
      }
      // A Range includes inline Lexical chips and uses the browser's actual glyph metrics.
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      const bounds = range.getBoundingClientRect();
      setWraps(
        bounds.width > width || bounds.height > parseFloat(getComputedStyle(editor).lineHeight) + 1,
      );
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(footer);
    resize.observe(actions);
    resize.observe(editor);
    // Lexical can reconcile a restored draft after the parent layout effect.
    const mutations = new MutationObserver(measure);
    mutations.observe(editor, { childList: true, characterData: true, subtree: true });
    return () => {
      resize.disconnect();
      mutations.disconnect();
    };
  }, [contentRef, eligible, hasDraft]);
  return hasDraft && wraps;
}
