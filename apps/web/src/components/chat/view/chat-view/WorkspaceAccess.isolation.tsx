import { PROVIDER_DISPLAY_NAMES } from "@bigbud/contracts/constants/provider.constant.ts";
import type { WorkspaceIsolationProvider } from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import { isLocalExecutionTargetId, type ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { useContext, useEffect, useRef, useState } from "react";
import { WorkspaceReferenceContext } from "../../composer/ComposerAttachmentMenu";
import { MenuCheckboxItem, MenuItem } from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import {
  resolveProviderRuntimeExecutionTargetId,
  resolveWorkspaceExecutionTargetId,
} from "~/lib/providerExecutionTargets";
import type { ChatViewBaseState } from "./chat-view-base-state.hooks";
import type { ChatViewComposerDerivedState } from "./chat-view-composer-derived.hooks";
import { readWorkspaceAccessApi } from "./WorkspaceAccess.hooks";
import {
  markIsolationSaving,
  rememberIsolation,
  isolationChoice,
  isolationRequest,
  isIsolationProvider,
  matchesIsolationReply,
} from "../ChatView.workspaceIsolation";

export function codexIsolationItem(
  base: ChatViewBaseState,
  provider: ChatViewComposerDerivedState["selectedProvider"],
) {
  const { activeThread, activeProject, composerDraft } = base;
  if (
    !isIsolationProvider(provider) ||
    !base.isLocalDraftThread ||
    base.runtimeMode !== "approval-required" ||
    !activeThread ||
    !activeProject ||
    activeThread.projectId !== activeProject.id ||
    activeThread.id !== base.threadId ||
    activeThread.messages.length ||
    activeThread.session ||
    activeThread.latestTurn ||
    activeThread.turnStartRequest ||
    activeThread.codexThreadId ||
    composerDraft.bootstrapSourceThreadId ||
    composerDraft.shellMode ||
    ![activeThread, activeProject].every(
      (target) =>
        isLocalExecutionTargetId(resolveWorkspaceExecutionTargetId(target)) &&
        isLocalExecutionTargetId(resolveProviderRuntimeExecutionTargetId(target)),
    )
  )
    return null;
  return (
    <IsolationItem
      key={`${base.threadId}:${provider}`}
      threadId={base.threadId}
      provider={provider}
    />
  );
}

// Mount inside the popup so ordinary drafts don't poll or preselect a session mode.
function IsolationItem({
  threadId,
  provider,
}: {
  threadId: ThreadId;
  provider: WorkspaceIsolationProvider;
}) {
  const name = PROVIDER_DISPLAY_NAMES[provider];
  const api = readWorkspaceAccessApi();
  const references = useContext(WorkspaceReferenceContext);
  const [confirmed, setConfirmed] = useState(false);
  const [selected, setSelected] = useState<boolean | null>(null);
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  useEffect(() => {
    if (!api?.isolation || !api.selectIsolation) return;
    let current = true;
    void api.isolation(isolationRequest(threadId, provider)).then(
      (result) => {
        if (!current) return;
        if (!result.available && result.provider && result.provider !== provider) {
          rememberIsolation(threadId, true, result.provider);
          setSelected(false);
          return;
        }
        if (!matchesIsolationReply(result, provider)) return;
        const remembered = isolationChoice(threadId);
        if (result.selected && (!remembered || remembered.provider === provider))
          rememberIsolation(threadId, true, provider);
        setConfirmed(result.selected);
        setSelected(result.selected || remembered?.provider === provider);
      },
      () => {
        if (current) setSelected(null);
      },
    );
    return () => {
      current = false;
    };
  }, [api, threadId, provider]);

  async function change(checked: boolean) {
    if (!api?.selectIsolation || saving.current || selected === null) return;
    if (!markIsolationSaving(threadId, true)) return;
    saving.current = true;
    rememberIsolation(threadId, true, provider, false);
    setPending(true);
    try {
      const result = await api.selectIsolation({
        ...isolationRequest(threadId, provider),
        selected: checked,
      });
      if (!matchesIsolationReply(result, provider) || result.selected !== checked)
        throw new Error("Selection not confirmed");
      rememberIsolation(threadId, result.selected, provider);
      setConfirmed(result.selected);
      setSelected(result.selected);
    } catch {
      setSelected(null);
      toastManager.add({
        type: "warning",
        title: `${name} isolation not confirmed`,
        description: "Reopen the attachment menu to check the session mode before sending.",
      });
    } finally {
      markIsolationSaving(threadId, false);
      saving.current = false;
      setPending(false);
    }
  }

  const previous = isolationChoice(threadId)?.provider;
  if (previous && previous !== provider)
    return (
      <MenuItem disabled>
        Switch back to {PROVIDER_DISPLAY_NAMES[previous]} to change isolation
      </MenuItem>
    );
  if (selected === null) return null;
  return (
    <>
      <MenuCheckboxItem
        variant="switch"
        checked={selected}
        disabled={pending}
        closeOnClick={false}
        onCheckedChange={(checked) => void change(checked)}
      >
        Isolated {name} session
        <span className="block text-xs text-muted-foreground">
          {pending
            ? "Saving session mode…"
            : provider === "codex"
              ? "Start this chat with scoped workspace access"
              : "Text only. A fresh process uses the configured local endpoint for each turn."}
        </span>
      </MenuCheckboxItem>
      {confirmed && selected && !pending && references?.draft && references.openCatalog ? (
        <MenuItem onClick={references.openCatalog}>Reference a project…</MenuItem>
      ) : null}
    </>
  );
}
