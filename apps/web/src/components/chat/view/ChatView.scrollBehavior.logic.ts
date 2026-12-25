import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type MessageId } from "@bigbud/contracts";

import { type ChatReaderPosition } from "../scroller/chatScroll.constants";
import { isScrollContainerNearBottom } from "../../../utils/scroll";
import { useChatScrollExtensions } from "./ChatView.scrollBehavior.extensions";

/** Sub-pixel layout and scroll rounding, not a real distance from the bottom. */
const AT_BOTTOM_TOLERANCE_PX = 2;

const distanceFromBottom = (element: HTMLElement) =>
  element.scrollHeight - element.clientHeight - element.scrollTop;

interface UseScrollBehaviorInput {
  activeThreadId: string | null;
  composerFooterActionLayoutKey: string;
  composerFooterHasWideActions: boolean;
  latestUserMessageId: MessageId | null;
  messageCount: number;
  /** `requestId:questionIndex` of the pending question card at the timeline end, else null. */
  pendingRequestKey: string | null;
  phase: string;
  composerFormRef: React.RefObject<HTMLFormElement | null>;
  shouldUseCompactComposerFooter: (width: number, options: { hasWideActions: boolean }) => boolean;
  shouldUseCompactComposerPrimaryActions: (
    width: number,
    options: { hasWideActions: boolean },
  ) => boolean;
}

export interface UseScrollBehaviorResult {
  messagesScrollElement: HTMLDivElement | null;
  setMessagesScrollContainerRef: (element: HTMLDivElement | null) => void;
  messagesScrollRef: React.RefObject<HTMLDivElement | null>;
  shouldAutoScrollRef: React.RefObject<boolean>;
  showScrollToBottom: boolean;
  isComposerFooterCompact: boolean;
  isComposerPrimaryActionsCompact: boolean;
  scrollMessagesToBottom: (behavior?: ScrollBehavior) => void;
  forceStickToBottom: () => void;
  scrollToMessage: (
    messageId: MessageId,
    options?: {
      align?: "start" | "center" | "end";
      behavior?: ScrollBehavior;
    },
  ) => boolean;
  scrollToUserTurnAnchor: (messageId: MessageId) => void;
  readerPosition: ChatReaderPosition;
  updateReaderPosition: (position: ChatReaderPosition) => void;
  onMessagesScroll: () => void;
  onMessagesWheel: (event: React.WheelEvent<HTMLDivElement>) => void;
  onMessagesPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
  onMessagesPointerUp: (event: React.PointerEvent<HTMLDivElement>) => void;
  onMessagesPointerCancel: (event: React.PointerEvent<HTMLDivElement>) => void;
  onMessagesTouchStart: (event: React.TouchEvent<HTMLDivElement>) => void;
  onMessagesTouchMove: (event: React.TouchEvent<HTMLDivElement>) => void;
  onMessagesTouchEnd: (event: React.TouchEvent<HTMLDivElement>) => void;
  onMessagesClickCapture: (event: React.MouseEvent<HTMLDivElement>) => void;
}

export function useScrollBehavior({
  activeThreadId,
  composerFooterActionLayoutKey,
  composerFooterHasWideActions,
  latestUserMessageId,
  messageCount,
  pendingRequestKey,
  phase,
  composerFormRef,
  shouldUseCompactComposerFooter,
  shouldUseCompactComposerPrimaryActions,
}: UseScrollBehaviorInput): UseScrollBehaviorResult {
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const [messagesScrollElement, setMessagesScrollElement] = useState<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const lastKnownScrollTopRef = useRef(0);
  const isPointerScrollActiveRef = useRef(false);
  const lastTouchClientYRef = useRef<number | null>(null);
  const pendingUserScrollUpIntentRef = useRef(false);
  const pendingAutoScrollFrameRef = useRef<number | null>(null);
  const pendingInteractionAnchorRef = useRef<{
    element: HTMLElement;
    top: number;
  } | null>(null);
  const pendingInteractionAnchorFrameRef = useRef<number | null>(null);
  /** A transcript control was used since the last time at the bottom, so its place matters. */
  const readingInPlaceRef = useRef(false);
  const composerFormHeightRef = useRef(0);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [isComposerFooterCompact, setIsComposerFooterCompact] = useState(false);
  const [isComposerPrimaryActionsCompact, setIsComposerPrimaryActionsCompact] = useState(false);

  const setMessagesScrollContainerRef = useCallback((element: HTMLDivElement | null) => {
    messagesScrollRef.current = element;
    setMessagesScrollElement((current) => (current === element ? current : element));
  }, []);

  const scrollMessagesToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    const scrollContainer = messagesScrollRef.current;
    if (!scrollContainer) return;
    scrollContainer.scrollTo({ top: scrollContainer.scrollHeight, behavior });
    lastKnownScrollTopRef.current = scrollContainer.scrollTop;
    shouldAutoScrollRef.current = true;
    readingInPlaceRef.current = false;
  }, []);

  const cancelPendingStickToBottom = useCallback(() => {
    const pendingFrame = pendingAutoScrollFrameRef.current;
    if (pendingFrame === null) return;
    pendingAutoScrollFrameRef.current = null;
    window.cancelAnimationFrame(pendingFrame);
  }, []);

  const cancelPendingInteractionAnchorAdjustment = useCallback(() => {
    const pendingFrame = pendingInteractionAnchorFrameRef.current;
    if (pendingFrame === null) return;
    pendingInteractionAnchorFrameRef.current = null;
    window.cancelAnimationFrame(pendingFrame);
  }, []);

  const scheduleStickToBottom = useCallback(() => {
    if (pendingAutoScrollFrameRef.current !== null) return;
    pendingAutoScrollFrameRef.current = window.requestAnimationFrame(() => {
      pendingAutoScrollFrameRef.current = null;
      scrollMessagesToBottom();
    });
  }, [scrollMessagesToBottom]);

  const forceStickToBottom = useCallback(() => {
    cancelPendingStickToBottom();
    scrollMessagesToBottom();
    scheduleStickToBottom();
  }, [cancelPendingStickToBottom, scheduleStickToBottom, scrollMessagesToBottom]);

  const { readerPosition, scrollToMessage, scrollToUserTurnAnchor, updateReaderPosition } =
    useChatScrollExtensions({
      activeThreadId,
      latestUserMessageId,
      messagesScrollRef,
      scheduleStickToBottom,
      setShowScrollToBottom,
      shouldAutoScrollRef,
    });

  const onMessagesClickCapture = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const scrollContainer = messagesScrollRef.current;
      if (!scrollContainer || !(event.target instanceof Element)) return;

      const trigger = event.target.closest<HTMLElement>(
        "button, summary, [role='button'], [data-scroll-anchor-target]",
      );
      if (!trigger || !scrollContainer.contains(trigger)) return;
      readingInPlaceRef.current = true;
      if (trigger.closest("[data-scroll-anchor-ignore]")) return;

      pendingInteractionAnchorRef.current = {
        element: trigger,
        top: trigger.getBoundingClientRect().top,
      };

      cancelPendingInteractionAnchorAdjustment();
      pendingInteractionAnchorFrameRef.current = window.requestAnimationFrame(() => {
        pendingInteractionAnchorFrameRef.current = null;
        const anchor = pendingInteractionAnchorRef.current;
        pendingInteractionAnchorRef.current = null;
        const activeScrollContainer = messagesScrollRef.current;
        if (!anchor || !activeScrollContainer) return;
        if (!anchor.element.isConnected || !activeScrollContainer.contains(anchor.element)) return;

        const nextTop = anchor.element.getBoundingClientRect().top;
        const delta = nextTop - anchor.top;
        if (Math.abs(delta) < 0.5) return;

        activeScrollContainer.scrollTop += delta;
        lastKnownScrollTopRef.current = activeScrollContainer.scrollTop;
      });
    },
    [cancelPendingInteractionAnchorAdjustment],
  );

  const onMessagesScroll = useCallback(() => {
    const scrollContainer = messagesScrollRef.current;
    if (!scrollContainer) return;
    const currentScrollTop = scrollContainer.scrollTop;
    const isNearBottom = isScrollContainerNearBottom(scrollContainer);
    if (distanceFromBottom(scrollContainer) <= AT_BOTTOM_TOLERANCE_PX) {
      readingInPlaceRef.current = false;
    }

    if (!shouldAutoScrollRef.current && isNearBottom) {
      shouldAutoScrollRef.current = true;
      pendingUserScrollUpIntentRef.current = false;
    } else if (shouldAutoScrollRef.current && pendingUserScrollUpIntentRef.current) {
      const scrolledUp = currentScrollTop < lastKnownScrollTopRef.current - 1;
      if (scrolledUp && !isNearBottom) {
        shouldAutoScrollRef.current = false;
      }
      pendingUserScrollUpIntentRef.current = false;
    } else if (shouldAutoScrollRef.current && isPointerScrollActiveRef.current) {
      const scrolledUp = currentScrollTop < lastKnownScrollTopRef.current - 1;
      if (scrolledUp && !isNearBottom) {
        shouldAutoScrollRef.current = false;
      }
    } else if (shouldAutoScrollRef.current && !isNearBottom) {
      // Catch-all for keyboard/assistive scroll interactions.
      const scrolledUp = currentScrollTop < lastKnownScrollTopRef.current - 1;
      if (scrolledUp) {
        shouldAutoScrollRef.current = false;
      }
    }

    const nextShowScrollToBottom = !shouldAutoScrollRef.current;
    setShowScrollToBottom((current) =>
      current === nextShowScrollToBottom ? current : nextShowScrollToBottom,
    );
    lastKnownScrollTopRef.current = currentScrollTop;
  }, []);

  const onMessagesWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    if (event.deltaY < 0) {
      pendingUserScrollUpIntentRef.current = true;
    }
  }, []);

  const onMessagesPointerDown = useCallback((_event: React.PointerEvent<HTMLDivElement>) => {
    isPointerScrollActiveRef.current = true;
  }, []);

  const onMessagesPointerUp = useCallback((_event: React.PointerEvent<HTMLDivElement>) => {
    isPointerScrollActiveRef.current = false;
  }, []);

  const onMessagesPointerCancel = useCallback((_event: React.PointerEvent<HTMLDivElement>) => {
    isPointerScrollActiveRef.current = false;
  }, []);

  const onMessagesTouchStart = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    const touch = event.touches[0];
    if (!touch) return;
    lastTouchClientYRef.current = touch.clientY;
  }, []);

  const onMessagesTouchMove = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    const touch = event.touches[0];
    if (!touch) return;
    const previousTouchY = lastTouchClientYRef.current;
    if (previousTouchY !== null && touch.clientY > previousTouchY + 1) {
      pendingUserScrollUpIntentRef.current = true;
    }
    lastTouchClientYRef.current = touch.clientY;
  }, []);

  const onMessagesTouchEnd = useCallback((_event: React.TouchEvent<HTMLDivElement>) => {
    lastTouchClientYRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      cancelPendingStickToBottom();
      cancelPendingInteractionAnchorAdjustment();
    };
  }, [cancelPendingInteractionAnchorAdjustment, cancelPendingStickToBottom]);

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
  }, [activeThreadId, scheduleStickToBottom]);

  useLayoutEffect(() => {
    void composerFooterActionLayoutKey;
    const composerForm = composerFormRef.current;
    if (!composerForm) return;
    const measureComposerFormWidth = () => composerForm.clientWidth;
    const measureFooterCompactness = () => {
      const composerFormWidth = measureComposerFormWidth();
      const footerCompact = shouldUseCompactComposerFooter(composerFormWidth, {
        hasWideActions: composerFooterHasWideActions,
      });
      const primaryActionsCompact =
        footerCompact &&
        shouldUseCompactComposerPrimaryActions(composerFormWidth, {
          hasWideActions: composerFooterHasWideActions,
        });

      return {
        primaryActionsCompact,
        footerCompact,
      };
    };

    composerFormHeightRef.current = composerForm.getBoundingClientRect().height;
    const initialCompactness = measureFooterCompactness();
    setIsComposerPrimaryActionsCompact((current) =>
      current === initialCompactness.primaryActionsCompact
        ? current
        : initialCompactness.primaryActionsCompact,
    );
    setIsComposerFooterCompact((current) =>
      current === initialCompactness.footerCompact ? current : initialCompactness.footerCompact,
    );
    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      const [entry] = entries;
      if (!entry) return;

      const nextCompactness = measureFooterCompactness();
      setIsComposerPrimaryActionsCompact((previous) =>
        previous === nextCompactness.primaryActionsCompact
          ? previous
          : nextCompactness.primaryActionsCompact,
      );
      setIsComposerFooterCompact((previous) =>
        previous === nextCompactness.footerCompact ? previous : nextCompactness.footerCompact,
      );

      const nextHeight = entry.contentRect.height;
      const previousHeight = composerFormHeightRef.current;
      composerFormHeightRef.current = nextHeight;

      if (previousHeight > 0 && Math.abs(nextHeight - previousHeight) < 0.5) return;
      if (!shouldAutoScrollRef.current) return;
      // Content opened by a click grows below the reader without a scroll event, so auto-scroll is
      // still on. Following would throw away the row they clicked. Growth without a click (rows
      // being measured, a running turn) is still followed.
      const scroller = messagesScrollRef.current;
      if (scroller && readingInPlaceRef.current) {
        const composerGrowth = Math.max(0, nextHeight - previousHeight);
        if (distanceFromBottom(scroller) - composerGrowth > AT_BOTTOM_TOLERANCE_PX) return;
      }
      // Sticks before paint so the messages and composer move in the same frame, then again next
      // frame because rows measured after this scroll can still change the content height.
      forceStickToBottom();
    });

    observer.observe(composerForm);
    return () => {
      observer.disconnect();
    };
  }, [
    composerFooterActionLayoutKey,
    composerFooterHasWideActions,
    forceStickToBottom,
    composerFormRef,
    shouldUseCompactComposerFooter,
    shouldUseCompactComposerPrimaryActions,
  ]);

  // Pending request cards sit after the timeline entries, so a new card or question also sticks.
  useEffect(() => {
    void messageCount;
    void pendingRequestKey;
    if (!shouldAutoScrollRef.current) return;
    scheduleStickToBottom();
  }, [messageCount, pendingRequestKey, scheduleStickToBottom]);

  useEffect(() => {
    if (phase !== "running") return;
    if (!shouldAutoScrollRef.current) return;
    scheduleStickToBottom();
  }, [phase, scheduleStickToBottom]);

  return {
    messagesScrollElement,
    setMessagesScrollContainerRef,
    messagesScrollRef,
    shouldAutoScrollRef,
    showScrollToBottom,
    isComposerFooterCompact,
    isComposerPrimaryActionsCompact,
    scrollMessagesToBottom,
    forceStickToBottom,
    scrollToMessage,
    scrollToUserTurnAnchor,
    readerPosition,
    updateReaderPosition,
    onMessagesScroll,
    onMessagesWheel,
    onMessagesPointerDown,
    onMessagesPointerUp,
    onMessagesPointerCancel,
    onMessagesTouchStart,
    onMessagesTouchMove,
    onMessagesTouchEnd,
    onMessagesClickCapture,
  };
}
