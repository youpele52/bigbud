import { useEffect, useRef, useState } from "react";

import { useWhatsNewStore } from "../../stores/ui/whatsNew.store";
import { useGreetingNameDraft } from "../settings/GeneralSettingsGreetingName.hooks";
import { GREETING_NAME_TITLE, GreetingNameInput } from "../settings/GreetingNameInput";
import { Button } from "../ui/button";

/** Asks people without a saved name what bigbud should call them. Closing the dialog keeps a draft. */
export function WhatsNewNameCard() {
  const greetingName = useGreetingNameDraft();
  const { name, draft, saving, save } = greetingName;
  const [savedName, setSavedName] = useState<string | null>(null);
  const setNameDraft = useWhatsNewStore((state) => state.setNameDraft);
  const trimmed = draft.trim();
  const edited = trimmed !== "" && trimmed !== name;
  const latest = useRef({ draft, edited, saving, save });

  useEffect(() => {
    latest.current = { draft, edited, saving, save };
  });

  useEffect(() => {
    setNameDraft({
      hasUnsavedName: () => latest.current.edited || latest.current.saving,
      saveUnsavedName: () => {
        // A save that is already running finishes by itself after the dialog closes.
        const { draft, edited, saving, save } = latest.current;
        if (edited && !saving) void save(draft);
      },
    });
    return () => setNameDraft(null);
  }, [setNameDraft]);

  const submit = async () => {
    // The save reports success for an unchanged blank value, so only a real edit may confirm.
    if (!edited || saving) return;
    if (await save(draft)) setSavedName(trimmed);
  };

  // A name set in another window or device ends the offer, unless this field holds something else, even
  // blank while someone retypes.
  const showField = savedName === null && (name === "" || draft !== name || saving);

  return (
    <div aria-live="polite">
      {savedName !== null ? (
        <p className="rounded-lg border p-3 text-sm wrap-anywhere">
          Saved. bigbud will call you {savedName}.
        </p>
      ) : null}
      {showField ? (
        <section aria-label={GREETING_NAME_TITLE} className="space-y-3 rounded-lg border p-3">
          <div className="space-y-1">
            <h3 className="text-sm font-medium">{GREETING_NAME_TITLE}</h3>
            <p className="text-sm text-muted-foreground">
              Get greeted by name in new chats. Your name is never sent to AI providers.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <GreetingNameInput
              greetingName={greetingName}
              className="min-w-0 flex-1"
              onSubmit={() => void submit()}
            />
            <Button size="sm" disabled={!edited || saving} onClick={() => void submit()}>
              {saving ? "Saving..." : "Save"}
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
