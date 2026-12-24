import { PlusIcon } from "lucide-react";
import { useState } from "react";
import type { MaintenanceSnapshot } from "@bigbud/contracts/server/maintenance.ts";

import { useTimestampFormat } from "~/hooks/useTimestampFormat";
import { formatClock } from "~/utils/timestamp/timestamp.utils";
import { SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { MaintenanceOwnCommandDialog } from "./MaintenanceOwnCommandDialog";
import { MaintenanceProgramRow } from "./MaintenanceProgramRow";

const CATEGORY_TITLES = {
  program: "Programs",
  managed: "Managed components",
  missing: "Missing dependencies",
} as const;

export function MaintenanceProgramsSection({
  snapshot,
  onSnapshot,
}: {
  snapshot: MaintenanceSnapshot;
  onSnapshot: (snapshot: MaintenanceSnapshot) => void;
}) {
  const timestampFormat = useTimestampFormat();
  const [adding, setAdding] = useState(false);
  const formatTimestamp = (value: number | null) =>
    value === null ? "Not checked yet" : formatClock(value, timestampFormat, "date-time");
  return (
    <>
      {(["program", "managed", "missing"] as const).map((category) => {
        const programs = snapshot.programs.filter((program) => program.category === category);
        return (
          <SettingsSection
            key={category}
            id={
              category === "program"
                ? "maintenance-programs"
                : category === "managed"
                  ? "maintenance-managed"
                  : "maintenance-missing"
            }
            title={CATEGORY_TITLES[category]}
            headerAction={
              category === "program" && snapshot.canAddTools ? (
                <Button size="xs" variant="outline" onClick={() => setAdding(true)}>
                  <PlusIcon />
                  Add a tool
                </Button>
              ) : undefined
            }
          >
            {programs.map((program) => (
              <MaintenanceProgramRow
                key={program.id}
                formatTimestamp={formatTimestamp}
                program={program}
                snapshot={snapshot}
                onSnapshot={onSnapshot}
              />
            ))}
          </SettingsSection>
        );
      })}
      {adding ? (
        <MaintenanceOwnCommandDialog
          program={null}
          snapshot={snapshot}
          onSnapshot={onSnapshot}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </>
  );
}
