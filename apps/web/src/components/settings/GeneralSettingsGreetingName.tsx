import { useGreetingNameDraft } from "./GeneralSettingsGreetingName.hooks";
import { GREETING_NAME_TITLE, GreetingNameInput } from "./GreetingNameInput";
import { SettingResetButton, SettingsRow } from "./settingsLayout";

export const GREETING_NAME_DESCRIPTION =
  "An optional name or nickname for new-chat greetings. Shared across this bigbud instance; never sent to AI providers.";

export function GeneralSettingsGreetingName() {
  const greetingName = useGreetingNameDraft();
  const { name, draft, saving, save } = greetingName;

  return (
    <SettingsRow
      title={GREETING_NAME_TITLE}
      description={GREETING_NAME_DESCRIPTION}
      searchTerms={["name", "nickname", "greeting"]}
      resetAction={
        name && draft.trim() === name && !saving ? (
          <SettingResetButton label="greeting name" onClick={() => void save("")} />
        ) : null
      }
      control={
        <GreetingNameInput
          greetingName={greetingName}
          className="w-full sm:w-56"
          onBlur={() => void save(draft)}
          onSubmit={() => void save(draft)}
        />
      }
    />
  );
}
