import { ClientSettingsSchema, DEFAULT_CLIENT_SETTINGS } from "@bigbud/contracts/core/settings.ts";
import { useLocalStorage } from "./useLocalStorage";
import {
  CLIENT_SETTINGS_STORAGE_KEY,
  CLIENT_SETTINGS_STORAGE_OPTIONS,
} from "./useSettings.storage";

/** Clock preferences are device-local and available even while disconnected. */
export function useTimestampFormat() {
  const [settings] = useLocalStorage(
    CLIENT_SETTINGS_STORAGE_KEY,
    DEFAULT_CLIENT_SETTINGS,
    ClientSettingsSchema,
    CLIENT_SETTINGS_STORAGE_OPTIONS,
  );
  return settings.timestampFormat;
}
