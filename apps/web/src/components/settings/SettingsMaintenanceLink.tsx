import { useNavigate } from "@tanstack/react-router";
import { WrenchIcon } from "lucide-react";

import { Button } from "../ui/button";
import { readMaintenanceBridge } from "../maintenance/maintenance.client";

export function SettingsMaintenanceLink({ label = "Maintenance" }: { label?: string }) {
  const navigate = useNavigate();
  if (!readMaintenanceBridge()) return null;
  return (
    <Button
      size="xs"
      variant="outline"
      className="gap-1.5"
      onClick={() => void navigate({ to: "/settings/maintenance" })}
    >
      <WrenchIcon className="size-3.5" aria-hidden="true" />
      {label}
    </Button>
  );
}
