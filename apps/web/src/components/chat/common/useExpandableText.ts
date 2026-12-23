import { useLayoutEffect, useRef, useState } from "react";

/** Without a line threshold, measure overflow against the caller's CSS clamp. */
export function useExpandableText<TElement extends HTMLElement = HTMLParagraphElement>(
  text: string,
  typographyKey?: string,
  visibleLines?: number,
) {
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  const textRef = useRef<TElement>(null);
  useLayoutEffect(() => {
    const element = textRef.current;
    if (!element || (expanded && visibleLines === undefined)) return;
    const measure = () => {
      const limit =
        visibleLines === undefined
          ? element.clientHeight
          : visibleLines * parseFloat(getComputedStyle(element).lineHeight);
      setClamped(element.scrollHeight > limit + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, expanded, typographyKey, visibleLines]);
  return {
    textRef,
    expanded,
    canExpand: clamped || (visibleLines === undefined && expanded),
    toggle: () => setExpanded((value) => !value),
  };
}
