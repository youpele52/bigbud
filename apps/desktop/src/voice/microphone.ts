import { shell, systemPreferences } from "electron";

export const MACOS_MICROPHONE_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";

export function microphoneStatus() {
  return process.platform === "linux"
    ? "granted"
    : systemPreferences.getMediaAccessStatus("microphone");
}

export async function requestMicrophoneAccess() {
  const status = microphoneStatus();
  if (process.platform === "win32" && status !== "granted") {
    await shell.openExternal("ms-settings:privacy-microphone");
    return;
  }
  if (process.platform !== "darwin") return;
  if (status === "denied") {
    await shell.openExternal(MACOS_MICROPHONE_SETTINGS_URL);
  } else if (status === "not-determined" || status === "unknown") {
    await systemPreferences.askForMediaAccess("microphone");
  }
}
