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

import { composerPillStyles } from "../../composer/ComposerSurface.styles";

import { type ComposerPromptEditorHandle } from "../../composer/ComposerPromptEditor";
import { type ChatViewBaseState } from "./chat-view-base-state.hooks";
import { type ChatViewInteractionsState } from "./chat-view-interactions.hooks";
import { type ChatViewThreadDerivedState } from "./chat-view-thread-derived.hooks";

const interactiveSelector =
  "button, a, input, textarea, select, label, [contenteditable='true'], [role], [tabindex]";

export interface ComposerCollapseInput {
  /** The composer has focus or was explicitly expanded. */
  engaged: boolean;
  prompt: string;
  attachmentCount: number;
  hasReplyTarget: boolean;
  shellMode: boolean;
  pendingApproval: boolean;
  pendingUserInput: boolean;
  planFollowUp: boolean;
  queuedPromptCount: number;
  /** A running turn, background work, or queueing replaces the default footer actions. */
  turnActive: boolean;
  sendBusy: boolean;
  voiceActive: boolean;
  dragOver: boolean;
  menuOpen: boolean;
}

export function shouldCollapseComposer(input: ComposerCollapseInput): boolean {
  return (
    !input.engaged &&
    input.prompt.length === 0 &&
    input.attachmentCount === 0 &&
    !input.hasReplyTarget &&
    !input.shellMode &&
    !input.pendingApproval &&
    !input.pendingUserInput &&
    !input.planFollowUp &&
    input.queuedPromptCount === 0 &&
    !input.turnActive &&
    !input.sendBusy &&
    !input.voiceActive &&
    !input.dragOver &&
    !input.menuOpen
  );
}

const morphMotion = "duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none";
const fadeMotion = "transition-opacity duration-200 ease-out motion-reduce:transition-none";

/**
 * One surface morphs between the pill and the full composer. The content stays laid out at full
 * size and bottom-anchored, so the form keeps the expanded height while only the pill is visible.
 */
export function composerMorphClassNames({
  collapsed,
  compact = false,
}: {
  collapsed: boolean;
  compact?: boolean;
}) {
  const hiddenOrFadeIn = collapsed ? "opacity-0" : "delay-75 motion-reduce:delay-0";
  return {
    form: "flex flex-col justify-end",
    frame: cn(
      "min-h-0 [interpolate-size:allow-keywords] transition-[height,border-radius,background-color,border-color]",
      morphMotion,
      collapsed && cn(composerPillStyles.shape, "rounded-[1.75rem]"),
    ),
    surface: cn(
      "flex h-full flex-col justify-end transition-[border-radius,background-color,border-color,box-shadow]",
      morphMotion,
      collapsed && "relative overflow-hidden rounded-[calc(1.75rem-1px)]",
    ),
    content: "shrink-0",
    body: cn(fadeMotion, hiddenOrFadeIn),
    // Centres the bottom-anchored footer row in the pill without changing its laid-out height.
    footer: cn(
      "transition-transform",
      morphMotion,
      collapsed && (compact ? "sm:-translate-y-0.5" : "translate-y-0.5"),
    ),
    footerLeading: cn(fadeMotion, hiddenOrFadeIn),
  };
}

/** Keeps the form at the expanded composer's height so collapsing never shifts the layout. */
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
  input: Omit<ComposerCollapseInput, "engaged">,
  editorRef: RefObject<ComposerPromptEditorHandle | null>,
  formRef: RefObject<HTMLFormElement | null>,
  enabled = true,
) {
  const contentRef = useComposerReservedHeight(formRef, enabled);
  const [engaged, setEngaged] = useState(false);
  const focusWithinRef = useRef(false);
  const pointerDownInsideRef = useRef(false);
  const collapsed = enabled && shouldCollapseComposer({ ...input, engaged });
  const collapsedRef = useRef(collapsed);
  /** The composer would collapse as soon as it disengages. */
  const idleRef = useRef(false);
  useLayoutEffect(() => {
    collapsedRef.current = collapsed;
    idleRef.current = enabled && shouldCollapseComposer({ ...input, engaged: false });
  });
  const expand = useCallback(() => {
    setEngaged(true);
    editorRef.current?.focusAtEnd();
  }, [editorRef]);
  const onEditorFocus = useCallback(() => setEngaged(true), []);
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
        // Nothing is selectable while collapsed; keep blank presses from moving focus.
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
  return { collapsed, contentRef, expand, onEditorFocus, onFocus, onBlur, onMouseDown };
}

export function useChatViewComposerCollapse(input: {
  base: ChatViewBaseState;
  thread: ChatViewThreadDerivedState;
  interactions: ChatViewInteractionsState;
  turnActive: boolean;
  voiceActive: boolean;
  menuOpen: boolean;
  /** Only the main chat composer opts in; other composers render exactly as before. */
  collapsible: boolean;
  compact: boolean;
}) {
  const { base, thread, interactions, collapsible } = input;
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
      pendingUserInput:
        thread.isOpencodePendingUserInputMode || thread.activePendingUserInput !== null,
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
    collapsible,
  );
  const { onFocus, onBlur, onMouseDown } = collapse;
  return {
    ...collapse,
    morph: collapsible
      ? composerMorphClassNames({ collapsed: collapse.collapsed, compact: input.compact })
      : undefined,
    formHandlers: collapsible ? { onFocus, onBlur, onMouseDown } : {},
  };
}
