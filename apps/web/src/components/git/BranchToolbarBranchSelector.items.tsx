import type { GitBranch } from "@bigbud/contracts";
import { CheckIcon } from "lucide-react";
import { MenuItem, MenuSub, MenuSubPopup, MenuSubTrigger } from "../ui/menu";
import { BranchToolbarBranchActions } from "./BranchToolbarBranchActions";
import { WorktreeIcon } from "./WorktreeIcon";

export function BranchToolbarBranchSelectorItems(props: {
  itemValues: string[];
  checkoutPullRequestItemValue: string | null;
  createBranchItemValue: string | null;
  prReference: string | null;
  trimmedBranchQuery: string;
  branchByName: Map<string, GitBranch>;
  /** The branch shown on the trigger; it gets the leading check like the repository picker. */
  selectedBranchName: string | null;
  activeProjectCwd: string | null;
  isSelectingWorktreeBase: boolean;
  actionPending: boolean;
  checkoutBlockReason: (branch: GitBranch) => string | null;
  onSelect: (branch: GitBranch) => void;
  onCheckoutPullRequest: () => void;
  onCreateBranch: () => void;
  onRenameRequest: (branch: GitBranch) => void;
  onDeleteRequest: (branch: GitBranch) => void;
}) {
  return props.itemValues.map((itemValue) => {
    if (props.checkoutPullRequestItemValue && itemValue === props.checkoutPullRequestItemValue) {
      return (
        <MenuItem
          key={itemValue}
          disabled={props.actionPending}
          onClick={props.onCheckoutPullRequest}
        >
          <div className="flex min-w-0 flex-col items-start py-1">
            <span className="truncate font-medium">Checkout Pull Request</span>
            <span className="truncate text-xs text-muted-foreground">{props.prReference}</span>
          </div>
        </MenuItem>
      );
    }
    if (props.createBranchItemValue && itemValue === props.createBranchItemValue) {
      return (
        <MenuItem key={itemValue} disabled={props.actionPending} onClick={props.onCreateBranch}>
          <span className="truncate">Create new branch "{props.trimmedBranchQuery}"</span>
        </MenuItem>
      );
    }

    const branch = props.branchByName.get(itemValue);
    if (!branch) return null;
    const reason = props.checkoutBlockReason(branch);
    const hasSecondaryWorktree =
      branch.worktreePath && branch.worktreePath !== props.activeProjectCwd;
    const badge = branch.current
      ? "current"
      : hasSecondaryWorktree
        ? "worktree"
        : branch.isRemote
          ? "remote"
          : branch.isDefault
            ? "default"
            : null;

    return (
      <MenuSub key={itemValue}>
        <MenuSubTrigger>
          <span className="w-4 shrink-0">
            {branch.name === props.selectedBranchName ? <CheckIcon className="size-3" /> : null}
          </span>
          <span className="truncate">{itemValue}</span>
          {hasSecondaryWorktree && <WorktreeIcon />}
          {badge ? <span className="text-[10px] text-muted-foreground/45">{badge}</span> : null}
        </MenuSubTrigger>
        <MenuSubPopup sideOffset={4} className="w-56">
          <BranchToolbarBranchActions
            branch={branch}
            disabled={props.actionPending || reason !== null}
            selectLabel={props.isSelectingWorktreeBase ? "Select base branch" : "Switch branch"}
            onSelect={props.onSelect}
            onRenameRequest={props.onRenameRequest}
            onDeleteRequest={props.onDeleteRequest}
          />
          {reason && <p className="px-3 py-2 text-xs text-muted-foreground">{reason}</p>}
        </MenuSubPopup>
      </MenuSub>
    );
  });
}
