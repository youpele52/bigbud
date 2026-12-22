import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import { Fragment, memo } from "react";

import { MenuRadioGroup, MenuRadioItem, MenuSeparator as MenuDivider } from "../../ui/menu";
import { ComposerAccessFollowParent } from "./ComposerAccessFollowParent";

/**
 * Renders each published mode group as its own labelled radio list. Access-carrying groups
 * end with the child thread's parent link, when the composer provides one.
 */
export const ComposerModeGroups = memo(function ComposerModeGroups(props: {
  groups: ReadonlyArray<ServerProviderModeGroup>;
  selection: ProviderModeSelection;
  onOptionChange: (groupId: string, optionId: string) => void;
}) {
  return (
    <>
      {props.groups.map((group, index) => (
        <Fragment key={group.id}>
          {index > 0 ? <MenuDivider /> : null}
          <div className="px-2 py-1.5 font-medium text-muted-foreground text-xs">{group.label}</div>
          <MenuRadioGroup
            value={props.selection[group.id]?.option ?? ""}
            onValueChange={(value) => {
              if (!value || value === props.selection[group.id]?.option) return;
              props.onOptionChange(group.id, value);
            }}
          >
            {group.options.map((option) => (
              <MenuRadioItem
                key={option.id}
                value={option.id}
                disabled={option.available === false}
                {...(option.description || option.unavailableReason
                  ? { title: option.unavailableReason ?? option.description }
                  : {})}
              >
                {option.label}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </Fragment>
      ))}
      {props.groups.some((group) => group.carriesAccess) ? <ComposerAccessFollowParent /> : null}
    </>
  );
});
