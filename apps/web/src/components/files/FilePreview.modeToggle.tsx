import { File01Icon, Raw01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export function FilePreviewModeToggle({
  kind = "markdown",
  viewMode,
  onViewModeChange,
}: {
  kind?: "markdown" | "notebook";
  viewMode: "raw" | "preview";
  onViewModeChange: (mode: "raw" | "preview") => void;
}) {
  return (
    <ToggleGroup
      aria-label={`Switch ${kind} file view`}
      variant="toolbar"
      size="xs"
      className="shrink-0"
      value={[viewMode]}
      onValueChange={([next]) => {
        if (next === "raw" || next === "preview") onViewModeChange(next);
      }}
    >
      {(
        [
          ["raw", "Raw", `View raw ${kind}`, Raw01Icon],
          ["preview", "Preview", `View ${kind} preview`, File01Icon],
        ] as const
      ).map(([value, text, label, icon]) => (
        <Toggle key={value} aria-label={label} title={label} value={value}>
          <span className="group-data-[compact]/preview-header:hidden">{text}</span>
          <HugeiconsIcon
            icon={icon}
            size={16}
            aria-hidden="true"
            className="hidden group-data-[compact]/preview-header:block"
          />
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
