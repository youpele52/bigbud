import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import { ModelSelection } from "../orchestration/orchestration.provider";
import { ServerSettings } from "./settings";
import { ServerSettingsPatch } from "./settings.serverPatch";

it("keeps oh-my-pi opt-in and independent of existing Pi settings", () => {
  const { providers } = Schema.decodeUnknownSync(ServerSettings)({
    providers: { pi: { binaryPath: "/bin/pi" } },
  });
  expect(providers.pi.binaryPath).toBe("/bin/pi");
  expect(providers.ohMyPi).toEqual({ enabled: false, binaryPath: "omp", customModels: [] });
});

it("preserves oh-my-pi routing, thinking and external binary patches", () => {
  const selection = {
    provider: "ohMyPi",
    model: "same-model",
    subProviderID: "upstream",
    options: { thinkingLevel: "max" },
  };
  const patch = {
    providers: { ohMyPi: { enabled: true, binaryPath: "/opt/bin/omp" } },
    textGenerationModelSelection: selection,
  };
  expect(Schema.decodeUnknownSync(ServerSettingsPatch)(patch)).toEqual(patch);
  expect(Schema.decodeUnknownSync(ServerSettings)(patch)).toMatchObject(patch);
  const decode = Schema.decodeUnknownSync(ModelSelection);
  expect(Schema.encodeSync(ModelSelection)(decode(selection))).toEqual(selection);
  expect(() => decode({ ...selection, provider: "pi" })).toThrow();
  expect(() => decode({ ...selection, options: { thinkingLevel: "persistent" } })).toThrow();
  expect(() => decode({ ...selection, subProviderID: " " })).toThrow();
});
