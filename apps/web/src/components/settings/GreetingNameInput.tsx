import { GREETING_NAME_MAX_LENGTH } from "@bigbud/contracts/core/settings.greeting.ts";
import type { ComponentProps } from "react";

import { Input } from "../ui/input";
import type { useGreetingNameDraft } from "./GeneralSettingsGreetingName.hooks";

export const GREETING_NAME_TITLE = "What should bigbud call you?";

/** The greeting name field shared by Settings, the welcome tour and What's new. */
export function GreetingNameInput({
  greetingName,
  onSubmit,
  ...props
}: Omit<ComponentProps<typeof Input>, "onSubmit"> & {
  greetingName: ReturnType<typeof useGreetingNameDraft>;
  onSubmit: () => void;
}) {
  return (
    <Input
      aria-label={GREETING_NAME_TITLE}
      placeholder="Name or nickname"
      maxLength={GREETING_NAME_MAX_LENGTH}
      value={greetingName.draft}
      disabled={greetingName.saving}
      aria-busy={greetingName.saving}
      onChange={(event) => greetingName.setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          onSubmit();
        }
      }}
      {...props}
    />
  );
}
