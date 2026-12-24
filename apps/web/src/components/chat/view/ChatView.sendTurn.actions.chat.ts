import { readNativeApi } from "../../../rpc/nativeApi";
import {
  isolationMatches,
  restoreIsolationChoice,
  lockDraftIsolation,
  verifyIsolationForFirstSend,
  wantsIsolation,
} from "./ChatView.workspaceIsolation";
import { recordModelUsage } from "../../../models/recentlyUsedModels";
import type { ChatAttachment } from "../../../models/types";
import type { useRemoteExecutionAccessGate } from "../../../hooks/useRemoteExecutionAccessGate";
import { newCommandId, newMessageId } from "~/lib/utils";

import { DEFAULT_THREAD_TITLE, draftTitleFromMessage } from "./ChatView.threadTitle.logic";
import {
  buildOptimisticAttachments,
  buildThreadBootstrap,
  buildTurnAttachments,
} from "./ChatView.sendTurn.helpers";
import {
  persistThreadSettingsForNextTurnIfServer,
  prepareSendContext,
} from "./ChatView.sendTurn.actions.shared";
import { notifyOmittedTerminalContexts, prepareComposerPrompt } from "./ChatView.sendTurn.prepare";
import type { UseOnSendInput } from "./ChatView.sendTurn.types";
import { digestMaterializationRequest } from "../../../stores/materialization/materializationRequestDigest";
import {
  completeMaterialization,
  markMaterializationDispatching,
  prepareMaterializationForSend,
} from "./ChatView.sendTurn.materialization";
import { handleChatSendFailure } from "./ChatView.sendTurn.chat.failure";
import { preservePendingEnvMode } from "../../../lib/threadMaterialization.envMode";
import { ensureCopilotRuntimeForChat } from "../provider/copilotRuntime.guard";
import { useComposerDraftStore } from "../../../stores/composer";
import { resolveNextTurnWorkspaceForSend } from "./ChatView.sendTurn.workspace";
import { toastManager } from "../../ui/toast";

interface SendTurnActionInput {
  api: NonNullable<ReturnType<typeof readNativeApi>>;
  input: UseOnSendInput;
  onSend: () => Promise<void>;
  resetComposerDraft: () => void;
  ensureRemoteExecutionTargetAccess: ReturnType<
    typeof useRemoteExecutionAccessGate
  >["ensureRemoteExecutionTargetAccess"];
}

export async function sendChatTurn({
  api,
  input,
  onSend,
  resetComposerDraft,
  ensureRemoteExecutionTargetAccess,
}: SendTurnActionInput) {
  const {
    activeProject: project,
    activeThread: thread,
    selectedModel,
    selectedModelSelection,
    runtimeMode,
    interactionMode,
    bootstrapSourceThreadId,
    replyTarget,
    shouldAutoScrollRef,
  } = input;
  if (!thread) return;
  const isolationEligible =
    runtimeMode === "approval-required" && !bootstrapSourceThreadId && !input.isComposerShellMode;
  if (
    thread.session &&
    selectedModelSelection.provider === "copilot" &&
    isolationEligible &&
    !wantsIsolation(thread.id)
  )
    await restoreIsolationChoice(thread.id, "copilot", api.orchestration.workspaceAccess);
  if (!isolationMatches(thread.id, selectedModelSelection.provider, isolationEligible)) {
    input.setThreadError(
      thread.id,
      "Check the isolated provider in the attachment menu before sending. Your draft is safe.",
    );
    return;
  }
  const requestedWorkspace =
    useComposerDraftStore.getState().nextTurnWorkspaceByThreadId[thread.id];
  let nextTurnWorkspace = requestedWorkspace;
  if (requestedWorkspace || thread.worktreePath) {
    const issue = await resolveNextTurnWorkspaceForSend({
      ...(requestedWorkspace ? { selected: requestedWorkspace } : {}),
      thread,
      project: project ?? { cwd: null },
      listInventory: (cwd, executionTargetId, selectedPath) => {
        if (!api.worktrees) throw new Error("Worktree verification is unavailable.");
        return api.worktrees.list({
          cwd,
          executionTargetId,
          ...(selectedPath ? { selectedPath } : {}),
        });
      },
    });
    if (issue.issue) {
      toastManager.add({
        type: "warning",
        title: "Workspace not changed for this turn.",
        description: issue.issue,
      });
      return;
    }
    nextTurnWorkspace = issue.workspace;
    if (
      issue.recovered ||
      (requestedWorkspace &&
        issue.workspace &&
        (requestedWorkspace.branch !== issue.workspace.branch ||
          requestedWorkspace.name !== issue.workspace.name))
    )
      useComposerDraftStore.getState().setNextTurnWorkspace(thread.id, issue.workspace ?? null);
  }
  if (
    selectedModelSelection.provider === "copilot" &&
    !wantsIsolation(thread.id) &&
    !(await ensureCopilotRuntimeForChat(api, input.openCopilotSettings))
  )
    return;
  const prepared = await prepareComposerPrompt({ api, sendInput: input, resetComposerDraft });
  if (!prepared || !project) return;
  const {
    promptText: promptForSend,
    transformedPromptText: transformedPromptTextForSend,
    outgoingMessageText,
    images: composerImagesSnapshot,
    files: composerFilesSnapshot,
    annotations: composerAnnotationsSnapshot,
    terminalContexts: composerTerminalContextsSnapshot,
    expiredTerminalContextCount,
  } = prepared;

  const sendContext = await prepareSendContext({
    input,
    onSend,
    ensureRemoteExecutionTargetAccess,
  });
  if (!sendContext) {
    return;
  }
  const { threadIdForSend, isFirstMessage, baseBranchForWorktree, creationAdmission } = sendContext;
  const isDraft = creationAdmission.requiresCreate;
  const isServer = !isDraft;
  let turnStartSucceeded = false;
  const confirmDraft = isDraft || (isFirstMessage && !thread.session);
  const release = confirmDraft ? lockDraftIsolation(thread.id) : undefined;
  try {
    if (
      release === null ||
      (confirmDraft &&
        !(await verifyIsolationForFirstSend(
          thread.id,
          threadIdForSend,
          isolationEligible,
          api.orchestration.workspaceAccess,
          selectedModelSelection.provider,
        )))
    ) {
      toastManager.add({
        type: "warning",
        title: "Isolated session not confirmed",
        description:
          "Check the selected provider and session mode in the attachment menu. Your message has not been sent.",
      });
      return;
    }
    if (
      selectedModelSelection.provider === "copilot" &&
      !wantsIsolation(thread.id) &&
      !(await ensureCopilotRuntimeForChat(api, input.openCopilotSettings))
    )
      return;
    let messageIdForSend = newMessageId();
    let commandIdForSend = newCommandId();
    const messageCreatedAt = new Date().toISOString();
    const requestDigest = await digestMaterializationRequest({
      kind: "turn",
      ...(nextTurnWorkspace ? { nextTurnWorkspace } : {}),
      threadId: threadIdForSend,
      projectId: project.id,
      message: {
        role: "user",
        text: outgoingMessageText,
        replyToMessageId: replyTarget?.messageId ?? null,
        attachments: [
          ...composerImagesSnapshot.map(({ id, name, mimeType, sizeBytes }) => ({
            id,
            name,
            mimeType,
            sizeBytes,
          })),
          ...composerFilesSnapshot.map(({ id, name, sizeBytes }) => ({ id, name, sizeBytes })),
        ],
      },
      modelSelection: selectedModelSelection,
      runtimeMode,
      interactionMode,
      bootstrap: { isFirstMessage, baseBranchForWorktree, bootstrapSourceThreadId },
    });
    const materializationGate = await prepareMaterializationForSend({
      api,
      isDraft,
      threadId: threadIdForSend,
      projectId: project.id,
      commandId: commandIdForSend,
      messageId: messageIdForSend,
      kind: "turn",
      createdAt: messageCreatedAt,
      requestDigest,
      setThreadError: input.setThreadError,
      onThreadMaterialized: input.onThreadMaterialized,
    });
    if (!materializationGate.proceed) return;
    const materializationAttempt = materializationGate.attempt;
    if (materializationAttempt) {
      messageIdForSend = materializationAttempt.messageId;
      commandIdForSend = materializationAttempt.commandId;
    }

    input.sendInFlightRef.current = true;
    input.beginLocalDispatch({ preparingWorktree: Boolean(baseBranchForWorktree) });
    const turnAttachmentsPromise = buildTurnAttachments(
      composerImagesSnapshot,
      composerFilesSnapshot,
    );
    const optimisticAttachments: ChatAttachment[] = buildOptimisticAttachments(
      composerImagesSnapshot,
      composerFilesSnapshot,
    );
    input.setOptimisticUserMessages((existing) => [
      ...existing,
      {
        id: messageIdForSend,
        role: "user" as const,
        text: outgoingMessageText,
        ...(optimisticAttachments.length > 0 ? { attachments: optimisticAttachments } : {}),
        ...(replyTarget ? { replyTo: replyTarget } : {}),
        createdAt: messageCreatedAt,
        streaming: false,
      },
    ]);
    input.onOptimisticUserMessage?.(messageIdForSend);
    shouldAutoScrollRef.current = true;
    input.scrollToUserTurnAnchor(messageIdForSend);

    input.setThreadError(threadIdForSend, null);
    notifyOmittedTerminalContexts(expiredTerminalContextCount);
    resetComposerDraft();

    await (async () => {
      await persistThreadSettingsForNextTurnIfServer({
        isServer,
        persistThreadSettingsForNextTurn: input.persistThreadSettingsForNextTurn,
        params: {
          threadId: threadIdForSend,
          createdAt: messageCreatedAt,
          ...(selectedModel ? { modelSelection: selectedModelSelection } : {}),
          runtimeMode,
          interactionMode,
        },
      });

      const turnAttachments = await turnAttachmentsPromise;
      const seededTitle =
        isFirstMessage && (isDraft || thread.title.trim() === DEFAULT_THREAD_TITLE)
          ? draftTitleFromMessage(transformedPromptTextForSend)
          : undefined;
      const bootstrap = buildThreadBootstrap({
        thread,
        project,
        isDraft,
        isFirstMessage,
        promptText: transformedPromptTextForSend,
        modelSelection: selectedModelSelection,
        runtimeMode,
        interactionMode,
        baseBranchForWorktree,
        recoveryCommandId: commandIdForSend,
      });
      input.beginLocalDispatch({ preparingWorktree: false });
      await markMaterializationDispatching(materializationAttempt);
      const dispatchResult = await api.orchestration.dispatchCommand({
        type: "thread.turn.start",
        commandId: commandIdForSend,
        threadId: threadIdForSend,
        message: {
          messageId: messageIdForSend,
          role: "user",
          text: outgoingMessageText,
          attachments: turnAttachments,
          ...(replyTarget ? { replyToMessageId: replyTarget.messageId } : {}),
        },
        modelSelection: selectedModelSelection,
        runtimeMode,
        interactionMode,
        ...(nextTurnWorkspace ? { nextTurnWorkspace } : {}),
        ...(bootstrap ? { bootstrap } : {}),
        ...(bootstrapSourceThreadId ? { bootstrapSourceThreadId } : {}),
        ...(seededTitle ? { titleSeed: seededTitle } : {}),
        createdAt: messageCreatedAt,
      });
      if (bootstrapSourceThreadId) {
        input.clearBootstrapSourceThreadId(threadIdForSend);
      }
      turnStartSucceeded = true;
      if (isFirstMessage) preservePendingEnvMode(threadIdForSend, "local");
      await completeMaterialization(
        { threadId: threadIdForSend, onThreadMaterialized: input.onThreadMaterialized },
        materializationAttempt,
        dispatchResult.sequence,
      );
      recordModelUsage(
        selectedModelSelection.provider,
        selectedModelSelection.model,
        "subProviderID" in selectedModelSelection
          ? selectedModelSelection.subProviderID
          : undefined,
      );
    })().catch(async (err: unknown) => {
      turnStartSucceeded = await handleChatSendFailure({
        api,
        sendInput: input,
        error: err,
        materializationAttempt,
        turnStartSucceeded,
        threadId: threadIdForSend,
        messageId: messageIdForSend,
        promptText: promptForSend,
        images: composerImagesSnapshot,
        files: composerFilesSnapshot,
        annotations: composerAnnotationsSnapshot,
        terminalContexts: composerTerminalContextsSnapshot,
      });
    });
  } finally {
    release?.();
    creationAdmission.settle(turnStartSucceeded);
    input.sendInFlightRef.current = false;
    if (!turnStartSucceeded) input.resetLocalDispatch();
  }
}
