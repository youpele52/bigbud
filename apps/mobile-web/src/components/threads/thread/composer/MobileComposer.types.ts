import {
  type ApprovalRequestId,
  type ModelSelection,
  type ProviderApprovalDecision,
  type ProviderKind,
  type ServerProvider,
  type UserInputQuestion,
} from "@bigbud/contracts";
import type { PendingUserInputDraftAnswer } from "@bigbud/shared/pendingUserInput";
import type { MobilePendingApproval, MobilePendingUserInput } from "../../../../lib/mobileModels";
import type { MobileCommandDeliveryStatus } from "../../../../lib/mobileCommandDelivery.logic";
import type { MobileDecisionDeliveryNotice } from "./MobileComposerDeliveryNotice";
import type { MobileModesProps } from "./MobileComposerModes";

export interface MobileComposerProps {
  modes?: MobileModesProps;
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  disabled?: boolean | undefined;
  stateDependentActionsDisabled?: boolean | undefined;
  placeholder?: string | undefined;
  projectTitle?: string | undefined;
  workspaceExecutionTargetId?: string | null | undefined;
  isGitRepo?: boolean | undefined;
  activeThreadBranch?: string | null | undefined;
  activeWorktreePath?: string | null | undefined;
  currentGitBranch?: string | null | undefined;
  isRunning?: boolean | undefined;
  workingVerb?: string | undefined;
  onStop?: (() => void) | undefined;
  pendingApproval?: MobilePendingApproval | null | undefined;
  onRespondToApproval?: (requestId: ApprovalRequestId, decision: ProviderApprovalDecision) => void;
  pendingUserInput?: MobilePendingUserInput | null | undefined;
  userInputAnswers?: Record<string, PendingUserInputDraftAnswer> | undefined;
  userInputQuestionIndex?: number | undefined;
  isRespondingToUserInput?: boolean | undefined;
  onToggleUserInputOption?: (
    questionId: string,
    option: UserInputQuestion["options"][number],
    optionIndex: number,
  ) => void;
  onAdvanceUserInput?: () => void;
  onPreviousUserInputQuestion?: () => void;
  availableProviders?: ReadonlyArray<ServerProvider>;
  modelSelection?: ModelSelection | null;
  onModelSelectionChange?: (next: ModelSelection) => void;
  lockedProvider?: ProviderKind | null;
  onProviderUnlock?: () => void;
  onCheckDelivery?: (() => void) | undefined;
  deliveryFromPreviousAuthorization?: boolean;
  onResendDelivery?: (() => void) | undefined;
  decisionDelivery?: MobileDecisionDeliveryNotice | undefined;
  deliveryState?: MobileCommandDeliveryStatus;
  storageWarning?: string | null;
}
