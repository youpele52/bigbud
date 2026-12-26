import { SettingsPageContainer } from "./settingsLayout";
import { GeneralSettingsSection } from "./GeneralSettingsSection";
import { LearningProjectsSettingsSection } from "./LearningProjectsSettingsSection";
import { ThreadRetentionSettingsSection } from "./ThreadRetentionSettingsSection";
import { InyosiraIdleSettingsSection } from "./InyosiraIdleSettingsSection";
import { SearchSettingsSection } from "./SearchSettingsSection";
import { BrowserSettingsSection } from "./BrowserSettingsSection";
import { CommandLineToolSettingsSection } from "./CommandLineToolSettingsSection";

export function GeneralSettingsPanel() {
  return (
    <SettingsPageContainer>
      <GeneralSettingsSection />
      <ThreadRetentionSettingsSection />
      <InyosiraIdleSettingsSection />
      <SearchSettingsSection />
      <BrowserSettingsSection />
      <CommandLineToolSettingsSection />
      <LearningProjectsSettingsSection />
    </SettingsPageContainer>
  );
}
