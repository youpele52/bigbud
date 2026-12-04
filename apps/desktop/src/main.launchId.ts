import { randomUUID } from "node:crypto";

/**
 * One id per desktop app process. Renderers use it to tell an app restart (a new id) from a
 * reload, a dock reopen or an extra window in the same process (the same id).
 */
export const DESKTOP_LAUNCH_ID: string = randomUUID();
