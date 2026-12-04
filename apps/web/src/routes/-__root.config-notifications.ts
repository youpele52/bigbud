import { useEffectEvent, useRef } from "react";
import { toastManager } from "../components/ui/toast";
import { resolveAndPersistPreferredEditor } from "../models/editor";
import { readNativeApi } from "../rpc/nativeApi";
import {
  getServerConfigUpdatedNotification,
  useServerConfig,
  type ServerConfigUpdatedNotification,
  useServerConfigUpdatedSubscription,
} from "../rpc/serverState";

export function useServerConfigNotifications(
  serverConfig: ReturnType<typeof useServerConfig>,
): void {
  const seenId = useRef(getServerConfigUpdatedNotification()?.id ?? 0);
  const handleUpdate = useEffectEvent((notification: ServerConfigUpdatedNotification | null) => {
    if (!notification || notification.id <= seenId.current) return;
    seenId.current = notification.id;
    if (notification.source !== "keybindingsUpdated") return;
    const issue = notification.payload.issues.find((entry) =>
      entry.kind.startsWith("keybindings."),
    );
    if (!issue) {
      toastManager.add({
        type: "success",
        title: "Keybindings updated",
        description: "Keybindings configuration reloaded successfully.",
      });
      return;
    }
    toastManager.add({
      type: "warning",
      title: "Invalid keybindings configuration",
      description: issue.message,
      actionProps: {
        children: "Open keybindings.json",
        onClick: () => {
          const api = readNativeApi();
          if (!api) return;
          void Promise.resolve(serverConfig ?? api.server.getConfig())
            .then((config) => {
              const editor = resolveAndPersistPreferredEditor(config.availableEditors);
              if (!editor) throw new Error("No available editors found.");
              return api.shell.openInEditor(config.keybindingsConfigPath, editor);
            })
            .catch((error) => {
              toastManager.add({
                type: "error",
                title: "Unable to open keybindings file",
                description: error instanceof Error ? error.message : "Unknown error opening file.",
              });
            });
        },
      },
    });
  });
  useServerConfigUpdatedSubscription(handleUpdate);
}
