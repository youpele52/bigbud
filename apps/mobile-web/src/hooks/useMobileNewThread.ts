import { getMobileSessionAuthority } from "../lib/mobileSessionAuthority";
import { BUILT_IN_CHATS_PROJECT_ID, type ModelSelection, type ProjectId } from "@bigbud/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";

import { useMobileSessionState } from "../context/MobileSessionContext";
import { useMobileServerConfig } from "./useMobileServerConfig";
import { newThreadProviderModes } from "@bigbud/shared/providerModes";
import {
  createMobileDraftThread,
  makeMobileComposerDraftIdentity,
  setMobileDraftThread,
} from "../lib/mobileDraftThread";

export function useMobileNewThread() {
  const navigate = useNavigate();
  const { session } = useMobileSessionState();
  const { serverConfig } = useMobileServerConfig(session);

  const startNewThread = useCallback(
    (projectId: ProjectId, modelSelection: ModelSelection | null = null) => {
      // New threads start at the saved default access (or the provider's own override).
      const modes = serverConfig
        ? newThreadProviderModes(modelSelection?.provider, serverConfig)
        : undefined;
      const draft = createMobileDraftThread(projectId, modelSelection, modes);
      if (session) {
        setMobileDraftThread(
          makeMobileComposerDraftIdentity({
            backendBaseUrl: session.backendBaseUrl,
            sessionId: session.sessionId,
            authorityId: getMobileSessionAuthority(session),
            threadId: draft.threadId,
          }),
          draft,
        );
      }
      void navigate({
        to: "/mobile/thread/$threadId",
        params: { threadId: draft.threadId },
      });
    },
    [navigate, serverConfig, session],
  );

  const startNewChat = useCallback(
    (modelSelection: ModelSelection | null = null) => {
      startNewThread(BUILT_IN_CHATS_PROJECT_ID, modelSelection);
    },
    [startNewThread],
  );

  return { startNewThread, startNewChat };
}
