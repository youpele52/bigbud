import { useLayoutEffect } from "react";

import { isScrollContainerNearBottom } from "../../../utils/scroll";

/** Sub-pixel layout and scroll rounding, not a real distance from the bottom. */
export const AT_BOTTOM_TOLERANCE_PX = 2;

/** How long an opened chat may keep growing while its estimated row heights are measured. */
const OPEN_SETTLE_MS = 1_000;

export const distanceFromBottom = (element: HTMLElement) =>
  element.scrollHeight - element.clientHeight - element.scrollTop;

interface UseStickToBottomOnOpenInput {
  activeThreadId: string | null;
  hasMessages: boolean;
  messagesScrollElement: HTMLDivElement | null;
  messagesScrollRef: React.RefObject<HTMLDivElement | null>;
  /** A transcript control was just used, so its place matters more than the bottom. */
  readingInPlaceRef: React.RefObject<boolean>;
  scheduleStickToBottom: () => void;
  scrollMessagesToBottom: () => void;
  setShowScrollToBottom: React.Dispatch<React.SetStateAction<boolean>>;
  shouldAutoScrollRef: React.RefObject<boolean>;
}

/** Opens a chat at its bottom, and keeps it there while its rows get their real heights. */
export function useStickToBottomOnOpen({
  activeThreadId,
  hasMessages,
  messagesScrollElement,
  messagesScrollRef,
  readingInPlaceRef,
  scheduleStickToBottom,
  scrollMessagesToBottom,
  setShowScrollToBottom,
  shouldAutoScrollRef,
}: UseStickToBottomOnOpenInput) {
  useLayoutEffect(() => {
    if (!activeThreadId) return;
    shouldAutoScrollRef.current = true;
    setShowScrollToBottom(false);
    scheduleStickToBottom();
    const timeout = window.setTimeout(() => {
      const scrollContainer = messagesScrollRef.current;
      if (!scrollContainer) return;
      if (isScrollContainerNearBottom(scrollContainer)) return;
      scheduleStickToBottom();
    }, 96);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [
    activeThreadId,
    messagesScrollRef,
    scheduleStickToBottom,
    setShowScrollToBottom,
    shouldAutoScrollRef,
  ]);

  useLayoutEffect(() => {
    if (!activeThreadId || !hasMessages || !messagesScrollElement) return;
    if (typeof ResizeObserver === "undefined") return;
    const scroller = messagesScrollElement;
    let previousScrollHeight = scroller.scrollHeight;
    const observer = new ResizeObserver(() => {
      // Only a view that sat exactly at the bottom before this growth is moved, so a reader who
      // scrolled away, or a message anchored elsewhere, keeps its place.
      const wasAtBottom =
        previousScrollHeight - scroller.clientHeight - scroller.scrollTop <= AT_BOTTOM_TOLERANCE_PX;
      previousScrollHeight = scroller.scrollHeight;
      if (!wasAtBottom || !shouldAutoScrollRef.current || readingInPlaceRef.current) return;
      if (distanceFromBottom(scroller) > AT_BOTTOM_TOLERANCE_PX) scrollMessagesToBottom();
    });
    for (const child of scroller.children) observer.observe(child);
    const timeout = window.setTimeout(() => observer.disconnect(), OPEN_SETTLE_MS);
    return () => {
      window.clearTimeout(timeout);
      observer.disconnect();
    };
  }, [
    activeThreadId,
    hasMessages,
    messagesScrollElement,
    readingInPlaceRef,
    scrollMessagesToBottom,
    shouldAutoScrollRef,
  ]);
}
