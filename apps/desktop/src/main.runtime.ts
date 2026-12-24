import type { App } from "electron";
import {
  registerTerminalRenderingPolicy,
  resolveLinuxDisplayServer,
} from "./main.terminalRendering";

import {
  armLinuxGpuFallbackMarker,
  type LinuxDesktopRuntimeConfig,
  shouldArmLinuxGpuFallback,
} from "./main.linuxRuntime";
import {
  formatDesktopPerformanceSnapshot,
  logDesktopGpuFeatureStatus,
  scheduleDesktopPerformanceSnapshots,
} from "./main.performance";

export function installDesktopSingleInstanceLock(
  appInstance: Pick<App, "on" | "quit" | "requestSingleInstanceLock">,
  openMainWindow: () => void,
  quitDuplicateInstance: () => void = () => appInstance.quit(),
): void {
  if (appInstance.requestSingleInstanceLock()) {
    appInstance.on("second-instance", () => {
      openMainWindow();
    });
    return;
  }

  quitDuplicateInstance();
}

export function applyLinuxRuntimeSwitches(
  appInstance: Pick<App, "commandLine" | "disableHardwareAcceleration">,
  wmClass: string,
  runtimeConfig: LinuxDesktopRuntimeConfig,
): void {
  if (process.platform !== "linux") {
    return;
  }

  appInstance.commandLine.appendSwitch("class", wmClass);
  if (
    runtimeConfig.ozonePlatform === "wayland" ||
    (!runtimeConfig.ozonePlatform && process.env.XDG_SESSION_TYPE === "wayland")
  ) {
    const features = new Set(
      appInstance.commandLine.getSwitchValue("enable-features").split(",").filter(Boolean),
    );
    features.add("GlobalShortcutsPortal");
    appInstance.commandLine.appendSwitch("enable-features", [...features].join(","));
  }
  if (runtimeConfig.ozonePlatform) {
    appInstance.commandLine.appendSwitch("ozone-platform", runtimeConfig.ozonePlatform);
  }
  if (runtimeConfig.disableHardwareAcceleration) {
    appInstance.disableHardwareAcceleration();
  }
}

export function registerDesktopRuntimeMonitoring(options: {
  readonly appInstance: Pick<App, "getAppMetrics" | "getGPUFeatureStatus" | "on">;
  readonly runtimeConfig: LinuxDesktopRuntimeConfig;
  readonly linuxGpuFallbackMarkerPath: string;
  readonly log: (message: string) => void;
}): void {
  registerTerminalRenderingPolicy(
    options.appInstance,
    options.runtimeConfig.disableHardwareAcceleration,
    process.platform,
    process.platform === "linux"
      ? resolveLinuxDisplayServer(options.runtimeConfig.ozonePlatform)
      : null,
  );
  options.log(
    `linux runtime config conservativeMode=${options.runtimeConfig.conservativeMode} disableHardwareAcceleration=${options.runtimeConfig.disableHardwareAcceleration} spellcheckEnabled=${options.runtimeConfig.spellcheckEnabled} backendMaxOldSpaceMb=${options.runtimeConfig.backendMaxOldSpaceMb ?? "default"} ozonePlatform=${options.runtimeConfig.ozonePlatform ?? "auto"} gpuFallbackMarkerArmed=${options.runtimeConfig.gpuFallbackMarkerArmed}`,
  );
  options.log(
    `performance snapshot label=ready ${formatDesktopPerformanceSnapshot(options.appInstance.getAppMetrics())}`,
  );
  scheduleDesktopPerformanceSnapshots(options.appInstance, options.log);
  options.appInstance.on("gpu-info-update", () => {
    logDesktopGpuFeatureStatus(options.appInstance, options.log);
  });
  options.appInstance.on("child-process-gone", (_event, details) => {
    options.log(
      `child process gone type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`,
    );
    if (
      process.platform === "linux" &&
      details.type === "GPU" &&
      shouldArmLinuxGpuFallback(details.reason)
    ) {
      armLinuxGpuFallbackMarker(options.linuxGpuFallbackMarkerPath);
      options.log(`linux gpu fallback marker armed reason=${details.reason}`);
    }
  });
}
