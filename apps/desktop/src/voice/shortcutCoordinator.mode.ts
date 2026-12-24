import type { VoicePreferences } from "@bigbud/contracts/voice";
import type { ShortcutBroker } from "./shortcutBroker";

export async function changeShortcutMode(
  registration: { preferences: VoicePreferences; generation: number },
  broker: Pick<ShortcutBroker, "bind" | "commit" | "rollback">,
  next: VoicePreferences,
  generation: number,
  current: () => boolean,
  save: () => void,
  disarm: () => void,
) {
  await broker.bind(next, generation);
  let committed = false;
  try {
    if (!current()) throw new Error("Voice window or suspension changed");
    await broker.commit(generation);
    committed = true;
    if (!current()) throw new Error("Voice window or suspension changed");
    save();
    registration.preferences = next;
    registration.generation = generation;
  } catch (error) {
    try {
      if (committed) {
        // Commit consumes the pending binding, so rollback can only restore an uncommitted change.
        const restore = generation + 1;
        await broker.bind(registration.preferences, restore);
        await broker.commit(restore);
        registration.generation = restore;
      } else await broker.rollback(generation);
    } catch {
      disarm();
    }
    throw error;
  }
}
