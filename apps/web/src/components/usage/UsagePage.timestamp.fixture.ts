import {
  ClientSettingsSchema,
  DEFAULT_CLIENT_SETTINGS,
  type TimestampFormat,
} from "@bigbud/contracts/core/settings.ts";
import { removeLocalStorageItem, setLocalStorageItem } from "~/hooks/useLocalStorage";
import { CLIENT_SETTINGS_STORAGE_KEY } from "~/hooks/useSettings.storage";

export function setUsageClock(timestampFormat: TimestampFormat) {
  setLocalStorageItem(
    CLIENT_SETTINGS_STORAGE_KEY,
    { ...DEFAULT_CLIENT_SETTINGS, timestampFormat },
    ClientSettingsSchema,
  );
  window.dispatchEvent(new StorageEvent("storage", { key: CLIENT_SETTINGS_STORAGE_KEY }));
}

export function clearUsageClock() {
  removeLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY);
}
