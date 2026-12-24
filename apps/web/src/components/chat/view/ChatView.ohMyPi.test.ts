import { ThreadId } from "@bigbud/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { resolveNewThreadModes } from "~/models/provider/providerModeDefaults.models";
import { useProviderModeDraftStore } from "~/stores/composer/providerModeDraft.store";
import { normalizeModelSelection } from "~/stores/composer/normalization.store.models";
import { upsertModelSelectionWithOptions } from "~/stores/composer/actions.model.store.options";
import { modelPickerValue } from "./ChatView.modelSelection.logic";
import { buildThreadBootstrap } from "./ChatView.sendTurn.helpers";

const config = vi.hoisted(() => ({
  settings: { defaultAgentAccess: "approval-required", providerModeDefaults: {} },
  providers: [
    {
      provider: "ohMyPi",
      modeGroups: [
        {
          id: "permissions",
          carriesAccess: true,
          options: [
            { id: "native", isDefault: true, grantsAccess: "full-access" },
            { id: "always-ask", grantsAccess: "approval-required" },
            { id: "write", grantsAccess: "auto-accept-edits" },
            { id: "yolo", grantsAccess: "full-access" },
          ],
        },
        {
          id: "mode",
          carriesAccess: false,
          options: [
            { id: "chat", isDefault: true },
            { id: "plan", interaction: "plan" },
          ],
        },
      ],
    },
  ],
}));
vi.mock("~/rpc/serverState", () => ({ getServerConfig: () => config }));
const id = ThreadId.make("omp-draft");
afterEach(() => {
  useProviderModeDraftStore.getState().setDraft(id, null);
  config.settings.providerModeDefaults = {};
});

it.each([
  ["native", "full-access"],
  ["always-ask", "approval-required"],
  ["write", "auto-accept-edits"],
  ["yolo", "full-access"],
])("sends %s instead of applying global access", (option, runtimeMode) => {
  if (option !== "native")
    config.settings.providerModeDefaults = {
      ohMyPi: [
        { group: "permissions", option },
        { group: "mode", option: "chat" },
      ],
    };
  const modes = resolveNewThreadModes("ohMyPi", id);
  expect(modes).toEqual({ runtimeMode, interactionMode: "default" });
  const bootstrap = buildThreadBootstrap({
    thread: { id, title: "Draft", createdAt: "2026-12-22T00:00:00Z" },
    project: { id: "project" },
    isDraft: true,
    isFirstMessage: true,
    promptText: "Hello",
    modelSelection: { provider: "ohMyPi", model: "default" },
    ...modes,
  } as never);
  expect(bootstrap?.createThread?.providerModeSelection).toEqual({
    permissions: { option },
    mode: { option: "chat" },
  });
});

it("sends native permissions when a draft switches to Plan", () => {
  const provider = "ohMyPi";
  resolveNewThreadModes(provider, id);
  const draft = useProviderModeDraftStore.getState().byThreadId[id]?.[provider];
  if (!draft) throw new Error("Missing native draft");
  const selection = { ...draft.selection, mode: { option: "plan" } };
  useProviderModeDraftStore
    .getState()
    .setDraft(id, { ...draft, interactionMode: "plan", selection });
  const bootstrap = buildThreadBootstrap({
    thread: { id, title: "Draft", createdAt: "2026-12-22T00:00:00Z" },
    project: { id: "project" },
    isDraft: true,
    isFirstMessage: true,
    promptText: "Hello",
    modelSelection: { provider, model: "default" },
    runtimeMode: draft.runtimeMode,
    interactionMode: "plan",
  } as never);
  expect(bootstrap?.createThread?.providerModeSelection).toEqual({
    permissions: { option: "native" },
    mode: { option: "plan" },
  });
});

it("retains separate upstream identities and thinking levels across Pi and oh-my-pi", () => {
  for (const provider of ["pi", "ohMyPi"] as const) {
    for (const subProviderID of ["one", "two"]) {
      const input = { provider, model: "same", subProviderID, options: { thinkingLevel: "high" } };
      const selection = normalizeModelSelection(input);
      expect(selection).toEqual(input);
      expect(modelPickerValue(selection)).toBe(`same::${subProviderID}`);
      expect(
        upsertModelSelectionWithOptions(provider, selection ?? undefined, { thinkingLevel: "low" }),
      ).toEqual({ ...input, options: { thinkingLevel: "low" } });
    }
  }
});
