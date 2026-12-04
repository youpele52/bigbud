import type {
  TerminalAgentHookInstallProvider,
  TerminalAgentHookInstallStatus,
} from "@bigbud/contracts/workspace/terminal.agentHooks.ts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ensureNativeApi } from "../../rpc/nativeApi";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";

const STATUS_TEXT: Record<TerminalAgentHookInstallStatus["status"], string> = {
  absent: "Not installed",
  installed: "Installed",
  "update-required": "Update required after an app update",
  foreign: "A file bigbud did not write is in the way; it is left untouched",
  unavailable: "Not available on this server",
};

const ROWS: Record<
  TerminalAgentHookInstallProvider,
  { title: string; description: string; searchTerms: string[] }
> = {
  copilot: {
    title: "GitHub Copilot CLI hooks",
    description:
      "Copilot reads hooks only from files. This adds one bigbud-owned file to your Copilot hooks folder; it reports status only for Copilot runs inside bigbud panes and does nothing elsewhere.",
    searchTerms: ["copilot", "hooks", "github"],
  },
  opencode: {
    title: "OpenCode plugin",
    description:
      "Observe an explicit session with opencode run --standalone --session <id> followed by your message. The plugin does not observe shared servers or interactive sessions; those still work normally.",
    searchTerms: ["opencode", "plugin", "hooks"],
  },
};

/**
 * Providers without launch-scoped hook registration get an opt-in, removable bigbud-owned file.
 */
export function TerminalAgentHookInstallRow({
  provider,
}: {
  provider: TerminalAgentHookInstallProvider;
}) {
  const queryClient = useQueryClient();
  const install = ensureNativeApi().terminal.agentHookInstall;
  const queryKey = ["terminal-agent-hooks", provider] as const;
  const row = ROWS[provider];
  const status = useQuery({
    queryKey,
    queryFn: () => install!({ provider, action: "status" }),
    enabled: install !== undefined,
  });
  const change = useMutation({
    mutationFn: (action: "install" | "remove") => install!({ provider, action }),
    onSuccess: (result) => queryClient.setQueryData(queryKey, result),
  });
  const current = change.data ?? status.data;
  const state = current?.status;
  const busy = status.isLoading || change.isPending;
  return (
    <SettingsRow
      title={row.title}
      description={`${row.description} ${
        state ? STATUS_TEXT[state] : status.isError || change.isError ? "Status unavailable" : ""
      }`}
      searchTerms={row.searchTerms}
      control={
        <div className="flex gap-2">
          {state === "installed" || state === "update-required" ? (
            <>
              {state === "update-required" && (
                <Button size="sm" disabled={busy} onClick={() => change.mutate("install")}>
                  Update
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => change.mutate("remove")}
              >
                Remove
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              disabled={busy || state !== "absent"}
              onClick={() => change.mutate("install")}
            >
              Install
            </Button>
          )}
        </div>
      }
    />
  );
}
