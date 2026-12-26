import { isMacDesktopApp } from "../../lib/macDesktopApp";
import { useSystemPermissions } from "../../lib/systemPermissions";
import { MacPermissionsLink } from "./MacPermissionsSettingsSection";

/** Why dictation is copy-only in other apps, naming the macOS permission when that is the cause. */
export function VoicePasteAccessNotice() {
  return (
    <p className="mx-4 mb-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-muted-foreground sm:mx-5">
      {isMacDesktopApp() ? <MacReason /> : <CopyOnlyReason />}
    </p>
  );
}

function MacReason() {
  const status = useSystemPermissions();
  if (status?.accessibility !== "denied") return <CopyOnlyReason />;
  return (
    <>
      Allow Accessibility to paste into other apps. Until then, dictation there is copy-only.{" "}
      <MacPermissionsLink />
    </>
  );
}

function CopyOnlyReason() {
  return "This system cannot currently confirm safe text insertion into other apps. External dictation is copy-only; no text is pasted automatically.";
}
