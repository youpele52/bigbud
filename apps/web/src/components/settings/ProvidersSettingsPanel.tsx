import type { ProviderKind } from "@bigbud/contracts";

import { SettingsPageContainer } from "./settingsLayout";
import { ComposerProvidersSettingsSection } from "./ComposerProvidersSettingsSection";
import { ProvidersSettingsSection } from "./ProvidersSettingsSection";
import { SettingsSection, SettingsRow } from "./settingsLayout";
import { SettingsMaintenanceLink } from "./SettingsMaintenanceLink";

export function ProvidersSettingsPanel({
  expandedProviders = [],
}: {
  readonly expandedProviders?: ReadonlyArray<ProviderKind>;
}) {
  return (
    <SettingsPageContainer>
      <SettingsSection title="Maintenance">
        <SettingsRow
          title="Provider update controls"
          description="Review background update policies and eligible provider installations."
          control={<SettingsMaintenanceLink label="Open Maintenance" />}
        />
      </SettingsSection>
      <ProvidersSettingsSection expandedProviders={expandedProviders} />
      <ComposerProvidersSettingsSection />
    </SettingsPageContainer>
  );
}
