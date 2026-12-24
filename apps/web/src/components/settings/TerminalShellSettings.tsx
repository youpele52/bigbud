import { SettingsRow } from "./settingsLayout";
import { LocalShellDefaultSelector } from "./LocalShellDefaultSelector";

export function TerminalShellSettings() {
  const defaultsDescription =
    "Choose the shell for new local terminals on this server. Automatic preserves your existing shell behavior. Running terminals and restarts keep their shell; new panes and splits inherit their source pane. Remote defaults are unchanged. Windows defaults remain unavailable until validated.";
  return (
    <SettingsRow
      title="Default shell profile"
      description={defaultsDescription}
      control={<LocalShellDefaultSelector />}
    />
  );
}
