import {
  type FocusEvent,
  type MouseEvent,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { cn } from "~/lib/utils";

import { usePillWrap } from "./ChatViewComposer.pillWrap";
import { useComposerPressHold } from "./ChatViewComposer.pressHold";
import { composerPillStyles } from "../../composer/ComposerSurface.styles";

import { type ComposerPromptEditorHandle } from "../../composer/ComposerPromptEditor";
import { type ChatViewBaseState } from "./chat-view-base-state.hooks";
import { type ChatViewInteractionsState } from "./chat-view-interactions.hooks";
import { type ChatViewThreadDerivedState } from "./chat-view-thread-derived.hooks";

const interactiveSelector =
  "button, a, input, textarea, select, label, [contenteditable='true'], [role], [tabindex]";

/**
 * What the collapsed composer does with the space it no longer fills: `keep-height` holds the
 * expanded height so centred content above stays still, `fit` gives the space back to the chat.
 */
export type ComposerCollapseMode = "keep-height" | "fit";

export interface ComposerCollapseInput {
  /** Explicitly opened to access the full controls. */
  engaged: boolean;
  prompt: string;
  wraps: boolean;
  attachmentCount: number;
  hasReplyTarget: boolean;
  shellMode: boolean;
  pendingApproval: boolean;
  planFollowUp: boolean;
  queuedPromptCount: number;
  /** A running turn, background work, or queueing replaces the default footer actions. */
  turnActive: boolean;
  sendBusy: boolean;
  voiceActive: boolean;
  dragOver: boolean;
  menuOpen: boolean;
}

/**
 * A turn paused only for the user's answer to a question does not keep the composer open: the
 * question is a chat card, so the composer may collapse. Background work still keeps it open.
 */
export function isComposerTurnActiveForCollapse(input: {
  defaultComposerState: boolean;
  questionPending: boolean;
  hasBackgroundWork: boolean;
}): boolean {
  if (input.defaultComposerState) return false;
  return !input.questionPending || input.hasBackgroundWork;
}

export function shouldCollapseComposer(input: ComposerCollapseInput): boolean {
  return (
    !input.engaged &&
    !input.wraps &&
    !/[\r\n]/.test(input.prompt) &&
    input.attachmentCount === 0 &&
    !input.hasReplyTarget &&
    !input.shellMode &&
    !input.pendingApproval &&
    !input.planFollowUp &&
    input.queuedPromptCount === 0 &&
    !input.turnActive &&
    !input.sendBusy &&
    !input.voiceActive &&
    !input.dragOver &&
    !input.menuOpen
  );
}

/**
 * One surface switches between the pill and the full composer, instantly and without animation.
 * The content stays laid out at full size and bottom-anchored, so its expanded height can still be
 * measured while only the pill is visible.
 */
export function composerMorphClassNames({
  collapsed,
  idle,
  compact = false,
}: {
  collapsed: boolean;
  idle: boolean;
  compact?: boolean;
}) {
  const fullContent = collapsed ? "opacity-0" : "";
  return {
    form: "flex flex-col justify-end",
    frame: cn("min-h-0", collapsed && cn(composerPillStyles.shape, "rounded-[1.75rem]")),
    surface: cn(
      "flex h-full flex-col justify-end",
      collapsed && "relative overflow-hidden rounded-[calc(1.75rem-1px)]",
      idle && "focus-within:[&_[data-chat-composer-collapsed-provider]>span]:invisible",
    ),
    content: "shrink-0",
    body: collapsed ? "invisible" : "",
    // Reserve the editor's normal minimum height while it sits over the footer.
    input: collapsed ? cn("static before:block", compact ? "before:h-9" : "before:h-17.5") : "",
    editor: collapsed
      ? cn(
          "visible absolute top-1/2 z-10 -translate-y-1/2 [left:var(--pill-left)] [width:var(--pill-width)] [&_[data-lexical-editor]]:min-h-0",
          // Lexical puts an empty div of its own before the visible placeholder, so match them all.
          "[&_[data-lexical-editor]~div]:truncate",
          // A suggestion shortens beside its key hint instead of pushing the hint out of the pill.
          "[&_[data-prompt-suggestion]]:flex [&_[data-prompt-suggestion]]:items-center [&_[data-prompt-suggestion]>span]:truncate",
          idle && "opacity-0 focus-within:opacity-100",
        )
      : "contents",
    // Centres the bottom-anchored footer row in the pill without changing its laid-out height.
    // The empty pill has no Send button, so hold its height to keep both states equally tall.
    footer: cn(
      "[&_[data-pill-actions]]:min-h-9 sm:[&_[data-pill-actions]]:min-h-8",
      collapsed && (compact ? "sm:-translate-y-0.5" : "translate-y-0.5"),
    ),
    footerLeading: fullContent,
  };
}

/** While enabled, keeps the form at the expanded composer's height so collapsing shifts nothing. */
function useComposerReservedHeight(formRef: RefObject<HTMLFormElement | null>, enabled: boolean) {
  const contentRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!enabled) return;
    const form = formRef.current;
    const content = contentRef.current;
    const surface = content?.parentElement;
    const frame = surface?.parentElement;
    if (!form || !content || !surface || !frame) return;
    const reserve = () => {
      // The voice pill hides the surface; keep the last reserved height so nothing around it jumps.
      if (content.offsetHeight === 0) return;
      // The surface fills the frame, so the difference is the frame padding plus surface border.
      const chrome = frame.offsetHeight - surface.clientHeight;
      form.style.minHeight = `${content.offsetHeight + chrome}px`;
    };
    reserve();
    const observer = new ResizeObserver(reserve);
    observer.observe(content);
    return () => {
      observer.disconnect();
      form.style.minHeight = "";
    };
  }, [formRef, enabled]);
  return contentRef;
}

export function useComposerCollapse(
  input: Omit<ComposerCollapseInput, "engaged" | "wraps">,
  editorRef: RefObject<ComposerPromptEditorHandle | null>,
  formRef: RefObject<HTMLFormElement | null>,
  /** Omit to keep the composer from collapsing. */
  mode: ComposerCollapseMode | undefined,
) {
  const enabled = mode !== undefined;
  const contentRef = useComposerReservedHeight(formRef, mode === "keep-height");
  const [engaged, setEngaged] = useState(false);
  const focusWithinRef = useRef(false);
  const pointerDownInsideRef = useRef(false);
  const eligible = enabled && shouldCollapseComposer({ ...input, engaged: false, wraps: false });
  const hasDraft = input.prompt.length > 0;
  const wraps = usePillWrap(contentRef, eligible, hasDraft);
  const collapsedRef = useRef(false);
  const pressHeld = useComposerPressHold(enabled, collapsedRef);
  const collapsed = eligible && !engaged && !wraps && !pressHeld;
  useLayoutEffect(() => {
    // A new or cleared draft and send transitions end a manual expansion.
    setEngaged(false);
  }, [hasDraft, input.sendBusy]);
  /** The composer would collapse as soon as it disengages. */
  const idleRef = useRef(false);
  useLayoutEffect(() => {
    collapsedRef.current = collapsed;
    idleRef.current = eligible && !wraps;
  });
  const expand = useCallback(() => {
    setEngaged(true);
    const editor = contentRef.current?.querySelector("[data-lexical-editor]");
    if (editor !== document.activeElement) editorRef.current?.focus();
  }, [contentRef, editorRef]);
  const disengageIfOutside = useCallback((container: HTMLElement) => {
    if (pointerDownInsideRef.current || focusWithinRef.current) return;
    if (!container.contains(document.activeElement)) setEngaged(false);
  }, []);
  // React focus events bubble through portals, so menus opened from the composer keep it engaged.
  const onFocus = useCallback(() => {
    focusWithinRef.current = true;
  }, []);
  const onBlur = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      focusWithinRef.current = false;
      // A blur caused by a press inside the composer is judged when that press ends.
      if (pointerDownInsideRef.current) return;
      const container = event.currentTarget;
      window.setTimeout(() => disengageIfOutside(container), 0);
    },
    [disengageIfOutside],
  );
  const onMouseDown = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      const container = event.currentTarget;
      const target = event.target as HTMLElement;
      if (collapsedRef.current) {
        // Keep blank presses from moving focus without blocking native editor selection.
        if (!target.closest(interactiveSelector) && target.closest("form") === container) {
          event.preventDefault();
        }
        return;
      }
      // Let presses select text natively; judge the blur once the press ends.
      pointerDownInsideRef.current = true;
      const onPressEnd = () => {
        pointerDownInsideRef.current = false;
        window.setTimeout(() => {
          const active = document.activeElement;
          if (container.contains(active)) return;
          if (active && active !== document.body) {
            disengageIfOutside(container);
          } else if (idleRef.current && window.getSelection()?.isCollapsed !== false) {
            // A blank press blurred an empty composer; keep it open and editable.
            editorRef.current?.focusAtEnd();
          } else {
            // Text was selected and nothing holds focus; the next press outside disengages.
            const onOutsidePress = (outside: PointerEvent) => {
              if (container.contains(outside.target as Node)) return;
              window.setTimeout(() => disengageIfOutside(container), 0);
            };
            document.addEventListener("pointerdown", onOutsidePress, { once: true, capture: true });
          }
        }, 0);
      };
      window.addEventListener("mouseup", onPressEnd, { once: true, capture: true });
    },
    [disengageIfOutside, editorRef],
  );
  return {
    collapsed,
    idle: collapsed && !hasDraft,
    contentRef,
    expand,
    onFocus,
    onBlur,
    onMouseDown,
  };
}

export function useChatViewComposerCollapse(input: {
  base: ChatViewBaseState;
  thread: ChatViewThreadDerivedState;
  interactions: ChatViewInteractionsState;
  turnActive: boolean;
  voiceActive: boolean;
  menuOpen: boolean;
  /** Only the main chat composer opts in; other composers render exactly as before. */
  collapseMode: ComposerCollapseMode | undefined;
  compact: boolean;
}) {
  const { base, thread, interactions, collapseMode } = input;
  const collapse = useComposerCollapse(
    {
      prompt: base.prompt,
      attachmentCount:
        base.composerImages.length +
        base.composerFiles.length +
        base.composerAnnotations.length +
        base.composerTerminalContexts.length,
      hasReplyTarget: Boolean(base.composerDraft.replyTarget),
      shellMode: base.composerDraft.shellMode,
      pendingApproval: thread.isComposerApprovalState,
      planFollowUp: thread.showPlanFollowUpPrompt,
      queuedPromptCount: interactions.promptQueue.queuedPrompts.length,
      turnActive: input.turnActive,
      sendBusy: thread.isSendBusy || thread.isPreparingWorktree,
      voiceActive: input.voiceActive,
      dragOver: base.isDragOverComposer,
      menuOpen: input.menuOpen,
    },
    base.composerEditorRef,
    base.composerFormRef,
    collapseMode,
  );
  const { onFocus, onBlur, onMouseDown } = collapse;
  return {
    ...collapse,
    morph: collapseMode
      ? composerMorphClassNames({
          collapsed: collapse.collapsed,
          idle: collapse.idle,
          compact: input.compact,
        })
      : undefined,
    formHandlers: collapseMode ? { onFocus, onBlur, onMouseDown } : {},
  };
}
