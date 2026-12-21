import type {
  ProviderInteractionMode,
  RuntimeMode,
} from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import {
  ProviderInteractionMode as Interaction,
  RuntimeMode as Access,
  type ThreadId,
} from "@bigbud/contracts";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import * as Schema from "effect/Schema";
import { composerStorageKey } from "./storageKey.store";

export interface ProviderModeDraft {
  readonly provider: string;
  readonly selection: ProviderModeSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

const storedDrafts = Schema.Struct({
  byThreadId: Schema.Record(
    Schema.String,
    Schema.Record(
      Schema.String,
      Schema.Struct({
        provider: Schema.String,
        selection: ProviderModeSelection,
        runtimeMode: Access,
        interactionMode: Interaction,
      }),
    ),
  ),
});

interface ProviderModeDraftState {
  readonly byThreadId: Readonly<Record<string, Readonly<Record<string, ProviderModeDraft>>>>;
  setDraft: (threadId: ThreadId, draft: ProviderModeDraft | null) => void;
}

export const useProviderModeDraftStore = create<ProviderModeDraftState>()(
  persist(
    (set) => ({
      byThreadId: {},
      setDraft: (threadId, draft) =>
        set((state) => {
          if (!draft) {
            const { [threadId]: _removed, ...rest } = state.byThreadId;
            return { byThreadId: rest };
          }
          const choices = { ...state.byThreadId[threadId], [draft.provider]: draft };
          return { byThreadId: { ...state.byThreadId, [threadId]: choices } };
        }),
    }),
    {
      name: `${composerStorageKey}:provider-modes`,
      merge: (saved, state) =>
        Schema.is(storedDrafts)(saved) ? { ...state, byThreadId: saved.byThreadId } : state,
    },
  ),
);

/** The draft when it still applies to this provider and these legacy values. */
export function validProviderModeDraft(
  draft: ProviderModeDraft | undefined,
  current: {
    readonly provider: string;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
  },
): ProviderModeDraft | undefined {
  return draft &&
    draft.provider === current.provider &&
    draft.runtimeMode === current.runtimeMode &&
    draft.interactionMode === current.interactionMode
    ? draft
    : undefined;
}

export function readValidProviderModeDraft(
  threadId: ThreadId,
  current: Parameters<typeof validProviderModeDraft>[1],
): ProviderModeDraft | undefined {
  return validProviderModeDraft(
    useProviderModeDraftStore.getState().byThreadId[threadId]?.[current.provider],
    current,
  );
}
