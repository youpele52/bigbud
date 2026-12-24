import { createContext } from "react";

// Portaled menus and submenus need the same height policy as their trigger.
export const CompactDropdownContext = createContext(false);

// The scroll container sits inside the popup's two 1px borders.
export const compactDropdownClassName =
  "[--dropdown-height:calc(min(50dvh,var(--available-height,100dvh))_-_2px)] max-h-(--dropdown-height)";

export function revealDropdownSelection(list: HTMLDivElement | null) {
  if (!list) return;
  const frame = requestAnimationFrame(() => {
    if (list.scrollHeight <= list.clientHeight) return;
    const selected = list.querySelector<HTMLElement>(
      '[aria-selected="true"], [role="menuitemradio"][aria-checked="true"], [data-current]',
    );
    if (!selected) return;
    // Scroll only this list, not the settings page or a parent menu.
    const item = selected.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    list.scrollTop += item.top - viewport.top - (viewport.height - item.height) / 2;
  });
  return () => cancelAnimationFrame(frame);
}
