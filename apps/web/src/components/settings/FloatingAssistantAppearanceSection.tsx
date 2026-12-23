import type { FloatingAssistantCaller } from "@bigbud/contracts/server/ipc.ts";
import { useEffect, useState } from "react";

import { MASCOT_ANIMATIONS } from "~/components/floating-assistant/mascotAssets";
import { BigbudLogo } from "~/components/sidebar/SidebarProjectItem";
import { Radio, RadioGroup } from "~/components/ui/radio-group";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function FloatingAssistantAppearanceSection() {
  const bridge = globalThis.window?.desktopBridge;
  const [caller, setCaller] = useState<FloatingAssistantCaller>("matte");

  const [pending, setPending] = useState(true);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!bridge?.getFloatingAssistantCaller) return;
    let mounted = true;
    void bridge.getFloatingAssistantCaller().then(
      (value) => {
        if (!mounted) return;
        setCaller(value);
        setPending(false);
      },
      () => {
        if (mounted) setError("Could not load the floating assistant appearance.");
      },
    );
    return () => {
      mounted = false;
    };
  }, [bridge]);

  if (!bridge?.getFloatingAssistantCaller || !bridge.setFloatingAssistantCaller) return null;
  return (
    <SettingsSection title="Floating assistant">
      <SettingsRow
        title="Floating assistant appearance"
        description="Choose the button that opens floating chat. Matte black is the default."
      >
        <RadioGroup
          disabled={pending}
          value={caller}
          className="mt-3 grid gap-2 sm:grid-cols-3"
          onValueChange={async (value) => {
            if (value !== "chrome" && value !== "logo" && value !== "matte") return;
            const update = bridge?.setFloatingAssistantCaller;
            if (!update || pending) return;
            const previous = caller;
            setPending(true);
            setError(undefined);
            setCaller(value);
            try {
              if (!(await update(value))) throw new Error("Appearance change denied");
            } catch {
              setCaller(previous);
              setError("Could not save the floating assistant appearance.");
            } finally {
              setPending(false);
            }
          }}
        >
          <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-border/70 px-3 py-2.5">
            <Radio value="logo" />
            <BigbudLogo decorative className="h-4" />
            <span className="text-sm font-medium">bigbud logo</span>
          </label>
          <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-border/70 px-3 py-2.5">
            <Radio value="matte" />
            <img src={MASCOT_ANIMATIONS.matte.okay} alt="" className="size-8 object-contain" />
            <span className="text-sm font-medium">Matte black</span>
          </label>
          <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-border/70 px-3 py-2.5">
            <Radio value="chrome" />
            <img src={MASCOT_ANIMATIONS.chrome.okay} alt="" className="size-8 object-contain" />
            <span className="text-sm font-medium">Chrome</span>
          </label>
        </RadioGroup>
        {error && (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {error}
          </p>
        )}
      </SettingsRow>
    </SettingsSection>
  );
}
