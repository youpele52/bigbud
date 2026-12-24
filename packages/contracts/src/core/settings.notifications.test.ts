import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import {
  ClientSettingsSchema,
  DEFAULT_CLIENT_SETTINGS,
  PERMISSION_REQUEST_TOAST_LIFETIME_SECONDS,
} from "./settings";

const decode = Schema.decodeUnknownSync(ClientSettingsSchema);

describe("permission request toast settings", () => {
  it("defaults new and existing settings to 15s and keep waiting", () => {
    for (const settings of [DEFAULT_CLIENT_SETTINGS, decode({ terminalFontSize: 14 })]) {
      expect(settings.permissionRequestToastLifetimeSeconds).toBe(15);
      expect(settings.permissionRequestTimeoutAction).toBe("wait");
    }
  });

  it("retains every preset and action", () => {
    for (const seconds of PERMISSION_REQUEST_TOAST_LIFETIME_SECONDS) {
      expect(
        decode({ permissionRequestToastLifetimeSeconds: seconds })
          .permissionRequestToastLifetimeSeconds,
      ).toBe(seconds);
    }
    for (const action of ["wait", "decline", "accept"]) {
      expect(
        decode({ permissionRequestTimeoutAction: action }).permissionRequestTimeoutAction,
      ).toBe(action);
    }
  });

  it("rejects values outside the presets", () => {
    expect(() => decode({ permissionRequestToastLifetimeSeconds: 10 })).toThrow();
    expect(() => decode({ permissionRequestTimeoutAction: "acceptForSession" })).toThrow();
  });
});
