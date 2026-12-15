import type {
  MaintenanceNotice,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";

import { SettingsRow, SettingsSection } from "../settings/settingsLayout";

function NoticeRow({ notice }: { notice: MaintenanceNotice }) {
  return (
    <SettingsRow
      embedded
      title={notice.title}
      description={notice.description}
      status={new Date(notice.timestamp).toLocaleString()}
      searchTerms={[notice.type, notice.installationId]}
    />
  );
}

export function MaintenanceHistorySection({ snapshot }: { snapshot: MaintenanceSnapshot }) {
  return (
    <SettingsSection id="maintenance-history" title="History">
      {snapshot.history.length === 0 ? (
        <p className="px-5 py-4 text-xs text-muted-foreground">No maintenance history yet.</p>
      ) : null}
      {snapshot.history.map((notice) => (
        <NoticeRow key={notice.id} notice={notice} />
      ))}
    </SettingsSection>
  );
}
