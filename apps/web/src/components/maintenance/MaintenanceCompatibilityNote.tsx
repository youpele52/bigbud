import type { MaintenanceProgram } from "@bigbud/contracts/server/maintenance.ts";

import { cn } from "~/lib/utils";

/** Information-only amber note that the offered version may not work inside bigbud. */
export function MaintenanceCompatibilityNote({
  program,
  className,
}: {
  program: Pick<MaintenanceProgram, "compatibilityNote">;
  className?: string | undefined;
}) {
  if (!program.compatibilityNote) return null;
  return (
    <p data-slot="maintenance-compatibility-note" className={cn("text-xs text-warning", className)}>
      {program.compatibilityNote}
    </p>
  );
}
