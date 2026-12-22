import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import type {
  ChatAttachment,
  ModelSelection,
  OrchestrationSession,
  OrchestrationThread,
  RuntimeMode,
  ThreadId,
} from "@bigbud/contracts";
import type { MessageId } from "@bigbud/contracts/core/baseSchemas";
import type { NextTurnWorkspace } from "@bigbud/contracts/workspace/nextTurnWorkspace.ts";
import { Effect } from "effect";

import type { CapabilityCatalog } from "../../capabilities/CapabilityCatalog.ts";
import type { ToolUpdateGateShape } from "../../command-admission/ToolUpdateGate.ts";
import type { GitCoreShape } from "../../git/Services/GitCore.ts";
import type { GitStatusBroadcasterShape } from "../../git/Services/GitStatusBroadcaster.ts";
import type { TextGenerationShape } from "../../git/Services/TextGeneration.ts";
import type { ProviderServiceShape } from "../../provider/Services/ProviderService.ts";
import type { ServerConfigShape } from "../../startup/config.ts";
import type { ServerSettingsShape } from "../../ws/serverSettings.ts";
import type { OrchestrationDispatchError } from "../Errors.ts";
import type { OrchestrationEngineShape } from "../Services/OrchestrationEngine.ts";
import type { ProviderCapabilityContextState } from "./ProviderCommandReactorSessionOps.capabilityContext.ts";

export interface SessionOpServices {
  readonly workspaceFallback?: import("../../workspace-access/WorkspaceFallback.ts").WorkspaceFallback;
  readonly workspaceCoordinator?:
    | typeof import("../../workspace-access/WorkspaceTurnCoordinator.ts").WorkspaceTurnCoordinator.Service
    | undefined;
  readonly metadataGeneration?: import("./ThreadMetadataGeneration.requests.ts").ThreadMetadataGenerationRequests;
  readonly threadDelegationRepository?: import("../../persistence/Services/ThreadDelegations.ts").ThreadDelegationRepositoryShape;
  /** Remembers sessions stopped for a tool update so their next turn resumes them. */
  readonly toolUpdates?: ToolUpdateGateShape | undefined;
  readonly orchestrationEngine: OrchestrationEngineShape;
  readonly providerService: ProviderServiceShape;
  readonly git: GitCoreShape;
  readonly gitStatusBroadcaster: GitStatusBroadcasterShape;
  readonly textGeneration: TextGenerationShape;
  readonly serverSettingsService: ServerSettingsShape;
  readonly serverConfig: ServerConfigShape;
  readonly threadModelSelections: Map<string, ModelSelection>;
  readonly capabilityContextStates: Map<string, ProviderCapabilityContextState>;
  readonly lastDispatchedWorkspace?: import("../../persistence/Services/LastDispatchedWorkspace.ts").LastDispatchedWorkspaceRepository;
  readonly setThreadSession: (input: {
    readonly threadId: ThreadId;
    readonly session: OrchestrationSession;
    readonly createdAt: string;
    readonly expectedSessionEpoch?: number;
    readonly expectedActiveTurnId?: import("@bigbud/contracts").TurnId;
    readonly advanceSessionEpoch?: boolean;
  }) => Effect.Effect<void, OrchestrationDispatchError>;
  readonly assertRuntimeStartAllowed: (
    threadId: ThreadId,
  ) => Effect.Effect<void, OrchestrationDispatchError>;
  readonly resolveThread: (threadId: ThreadId) => Effect.Effect<OrchestrationThread | undefined>;
}

export type SendTurnForThreadInput = {
  readonly threadId: ThreadId;
  readonly requestMessageId?: MessageId;
  readonly messageText: string;
  readonly providerInputText?: string;
  readonly capabilityCatalog?: CapabilityCatalog;
  readonly memoryContext?: string;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly modelSelection?: ModelSelection;
  readonly providerModeSelection?: ProviderModeSelection | undefined;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: "default" | "plan";
  readonly bootstrapSourceThreadId?: ThreadId;
  readonly nextTurnWorkspace?: NextTurnWorkspace;
  readonly createdAt: string;
};
