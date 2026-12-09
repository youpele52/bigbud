import type { ThreadId } from "@bigbud/contracts";
import type { WorktreeInventory } from "@bigbud/contracts/workspace/worktrees.ts";
import { StatusBanner } from "../common/StatusBanner";

export function BranchToolbarInventoryNotices(props: {
  readonly threadId: ThreadId;
  readonly targetId: string | undefined;
  readonly cwd: string | null;
  readonly inventory: WorktreeInventory | undefined;
  readonly inventoryError: unknown;
  readonly panel: boolean;
  readonly isGitRepo: boolean;
  readonly activeWorktreePath: string | null;
}) {
  const {
    threadId,
    targetId,
    cwd,
    inventory,
    inventoryError,
    panel,
    isGitRepo,
    activeWorktreePath,
  } = props;
  return (
    <>
      {inventory?.issues?.length ? (
        <StatusBanner
          dismissalKey={["worktree", threadId, targetId, cwd, "inventory-issues"]}
          variant="warning"
          className="col-span-3"
          dismissLabel="Dismiss workspace inventory warnings"
          description={
            <ul>
              {inventory.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          }
        />
      ) : null}
      {panel && isGitRepo && !activeWorktreePath && !inventory && inventoryError && (
        <StatusBanner
          dismissalKey={["worktree", threadId, targetId, cwd, "inventory-unavailable"]}
          variant="warning"
          dismissLabel="Dismiss worktree inventory warning"
          description="Worktree inventory is unavailable. Git changes and history remain accessible."
        />
      )}
      {activeWorktreePath && inventoryError && (
        <StatusBanner
          dismissalKey={["worktree", threadId, targetId, activeWorktreePath, "inspection-error"]}
          variant="error"
          className="col-span-3"
          dismissLabel="Dismiss workspace inspection error"
          description={
            <>
              Could not inspect the saved workspace. Its path may be missing or unsupported; history
              was not changed. {String(inventoryError)}
            </>
          }
        />
      )}
    </>
  );
}
