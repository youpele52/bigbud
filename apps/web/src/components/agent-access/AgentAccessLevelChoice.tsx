import type { RuntimeMode } from "@bigbud/contracts";
import { ShieldCheckIcon } from "lucide-react";

export const AGENT_ACCESS_PROMPT_TITLE = "How much can AI agents do on their own?";
export const AGENT_ACCESS_PROMPT_DESCRIPTION =
  "This is the starting access for every AI provider in bigbud. Each provider uses its own equivalent, and you can change it for a single chat, per provider, or for all of bigbud at any time.";

export const AGENT_ACCESS_OPTIONS: ReadonlyArray<{
  value: RuntimeMode;
  label: string;
  description: string;
  recommended?: boolean;
}> = [
  {
    value: "full-access",
    label: "Full access",
    description:
      "Agents run commands and edit files without asking. Needed for computer use, so agents can work in apps on this computer.",
    recommended: true,
  },
  {
    value: "auto-accept-edits",
    label: "Auto-accept edits",
    description: "Agents edit files without asking, and ask before running other actions.",
  },
  {
    value: "approval-required",
    label: "Supervised",
    description: "Agents ask before every file change and command.",
  },
];

/** The agent access levels offered on first launch and in Settings. */
export function AgentAccessLevelChoice({
  value,
  onChange,
  disabled = false,
}: {
  value: RuntimeMode;
  onChange: (value: RuntimeMode) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-3">
      <div role="group" aria-label="Agent access level" className="space-y-3">
        {AGENT_ACCESS_OPTIONS.map((option) => {
          const selected = value === option.value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={selected}
              disabled={disabled}
              onClick={() => onChange(option.value)}
              className={`flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
                selected ? "border-primary bg-primary/5" : "border-border bg-card hover:bg-accent"
              }`}
            >
              <div
                className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border-2 ${
                  selected ? "border-primary" : "border-muted-foreground"
                }`}
              >
                {selected && <div className="size-2.5 rounded-full bg-primary" />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium">{option.label}</span>
                  {option.recommended ? (
                    <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                      Recommended
                    </span>
                  ) : null}
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">{option.description}</p>
              </div>
            </button>
          );
        })}
      </div>

      <div className="mt-8 flex items-start gap-2 px-7 py-1">
        <ShieldCheckIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <p className="text-[11px] text-muted-foreground">
          You can change this anytime in Settings → Providers. Agents still ask when an action needs
          more access than you allowed.
        </p>
      </div>
    </div>
  );
}
