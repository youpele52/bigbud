import { createContext, type ComponentType } from "react";

/**
 * The moment renderer for `ChatGreeting`, provided by the desktop chat view. Kept as a slot so the
 * shared greeting stays free of app-shell imports (mobile web renders it too); `null` (the
 * default, e.g. the no-active-thread screen) shows no moment.
 */
export const ChatGreetingMomentSlot = createContext<ComponentType | null>(null);
