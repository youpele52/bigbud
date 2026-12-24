import { useState } from "react";

import { toastManager } from "../ui/toast.manager";

export function useRestartApplication() {
  const [restarting, setRestarting] = useState(false);
  const restart = async () => {
    if (restarting) return;
    setRestarting(true);
    try {
      const restartApplication = window.desktopBridge?.restartApplication;
      if (!restartApplication) throw new Error("Restart is unavailable");
      await restartApplication();
    } catch {
      setRestarting(false);
      toastManager.add({
        type: "error",
        title: "Could not restart bigbud",
        description: "Quit bigbud and open it again to reconnect.",
      });
    }
  };
  return { restart: () => void restart(), restarting };
}
