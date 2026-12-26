import { useNavigate } from "@tanstack/react-router";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SETTINGS_NAV_ITEMS } from "./SettingsSidebarNav.items";
import { stepSettingsVisit, useSettingsVisits } from "./settingsLastLocation";

const STEPS = [
  { step: -1, label: "Previous settings page", hint: "Back to", Icon: ChevronLeftIcon },
  { step: 1, label: "Next settings page", hint: "Forward to", Icon: ChevronRightIcon },
] as const;

/** Browser-style back and forward between the Settings pages visited in this session. */
export function SettingsHistoryButtons({ className }: { readonly className?: string }) {
  const navigate = useNavigate();
  const { visits, index } = useSettingsVisits();

  return (
    <div className={cn("flex shrink-0 items-center", className)}>
      {STEPS.map(({ step, label, hint, Icon }) => {
        const target = visits[index + step];
        const targetLabel = SETTINGS_NAV_ITEMS.find((item) => item.to === target)?.label;
        return (
          <Tooltip key={step}>
            <TooltipTrigger
              render={
                <Button
                  aria-label={label}
                  disabled={!target}
                  size="icon-xs"
                  variant="ghost"
                  onClick={() => {
                    const to = stepSettingsVisit(step);
                    // Replace, like the page list, so Escape and Back still leave Settings.
                    if (to) void navigate({ to, replace: true });
                  }}
                >
                  <Icon aria-hidden="true" className="size-4" />
                </Button>
              }
            />
            <TooltipPopup side="bottom">
              {hint} {targetLabel}
            </TooltipPopup>
          </Tooltip>
        );
      })}
    </div>
  );
}
