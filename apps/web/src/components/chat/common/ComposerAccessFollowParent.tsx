import { Link2Icon } from "lucide-react";
import { memo, useContext } from "react";

import { MenuItem } from "../../ui/menu";
import { ComposerAccessFollowContext } from "./ComposerAccessFollowParent.context";

/** Says whether a child's access follows its parent, and offers to follow it again. */
export const ComposerAccessFollowParent = memo(function ComposerAccessFollowParent() {
  const state = useContext(ComposerAccessFollowContext);
  if (!state) return null;
  if (state.following) {
    return (
      <>
        <div className="px-2 py-1.5 text-muted-foreground text-xs">Follows parent</div>
        {state.appliesOnNextSend ? (
          <div className="px-2 pb-1.5 text-muted-foreground text-xs">Applies on your next send</div>
        ) : null}
      </>
    );
  }
  return (
    <>
      <div className="px-2 py-1.5 text-muted-foreground text-xs">Set by you</div>
      <MenuItem disabled={state.disabled} onClick={state.onFollowParent}>
        <Link2Icon aria-hidden="true" className="size-4 shrink-0" />
        Follow parent
      </MenuItem>
    </>
  );
});
