import { SettingsPageContainer } from "./settingsLayout";
import { GeneralSettingsSection } from "./GeneralSettingsSection";
import { LearningProjectsSettingsSection } from "./LearningProjectsSettingsSection";
import { ThreadRetentionSettingsSection } from "./ThreadRetentionSettingsSection";
import { InyosiraIdleSettingsSection } from "./InyosiraIdleSettingsSection";
import { BrowserSettingsSection } from "./BrowserSettingsSection";
import { CommandLineToolSettingsSection } from "./CommandLineToolSettingsSection";
import { LegacySttMigrationNotice } from "./LegacySttMigrationNotice";

export function GeneralSettingsPanel() {
  return (
    <SettingsPageContainer>
      <LegacySttMigrationNotice />
      <GeneralSettingsSection />
      <ThreadRetentionSettingsSection />
      <InyosiraIdleSettingsSection />
      <BrowserSettingsSection />
      <CommandLineToolSettingsSection />
      <LearningProjectsSettingsSection />
    </SettingsPageContainer>
  );
}
