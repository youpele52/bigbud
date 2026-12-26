import { MenuItem } from "../ui/menu";
import {
  Progress,
  ProgressIndicator,
  ProgressLabel,
  ProgressTrack,
  ProgressValue,
} from "../ui/progress";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  formatAllowancePercent,
  formatAllowanceUsage,
  formatRemainingAllowance,
  remainingAllowanceColor,
  remainingAllowancePercent,
} from "./UsageSubscriptionLimits.logic";

/** Displays the same remaining-allowance semantics for quota windows and extra spending caps. */
export function UsageSubscriptionLimitProgress({
  label,
  utilization,
  resetLabel,
  description,
  inline = false,
}: {
  readonly label: string;
  readonly utilization: number;
  readonly resetLabel?: string | undefined;
  readonly inline?: boolean;
  readonly description?: string | undefined;
}) {
  const remaining = remainingAllowancePercent(utilization);
  const valueText = formatRemainingAllowance(remaining);
  const usageDetails = formatAllowanceUsage(utilization);
  const track = (
    <ProgressTrack>
      <ProgressIndicator style={{ backgroundColor: remainingAllowanceColor(remaining) }} />
    </ProgressTrack>
  );
  if (inline) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuItem
              closeOnClick={false}
              aria-label={`${label} · ${valueText}`}
              aria-description={resetLabel ? `Resets ${resetLabel}` : undefined}
              className="min-h-0 p-0 sm:min-h-0"
            />
          }
        >
          <Progress
            className="w-full grid-cols-[minmax(0,5.5rem)_minmax(2rem,1fr)_3rem] items-center"
            aria-label={label}
            aria-valuetext={remaining === 0 ? "Exhausted · 0% remaining" : valueText}
            value={remaining}
          >
            <ProgressLabel className="truncate font-normal">{label}</ProgressLabel>
            {track}
            <ProgressValue
              className={
                remaining === 0 ? "text-right text-destructive" : "text-right text-foreground"
              }
            >
              {() => formatAllowancePercent(remaining)}
            </ProgressValue>
          </Progress>
        </TooltipTrigger>
        <TooltipPopup>
          {label} · {remaining === 0 ? "Exhausted" : usageDetails}
          {resetLabel ? ` · Resets ${resetLabel}` : null}
        </TooltipPopup>
      </Tooltip>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger
        tabIndex={0}
        className="rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
        render={
          <Progress
            aria-label={label}
            aria-valuetext={valueText}
            aria-description={usageDetails}
            value={remaining}
          />
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <ProgressLabel>{label}</ProgressLabel>
          <ProgressValue className="ml-auto text-foreground">{() => valueText}</ProgressValue>
        </div>
        {track}
        {resetLabel ? (
          <div className="text-xs text-muted-foreground">Resets {resetLabel}</div>
        ) : null}
        {description ? <div className="text-xs text-muted-foreground">{description}</div> : null}
      </TooltipTrigger>
      <TooltipPopup>{usageDetails}</TooltipPopup>
    </Tooltip>
  );
}
