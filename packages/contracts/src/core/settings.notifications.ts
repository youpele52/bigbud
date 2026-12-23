import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** How long a "Permission needed" toast stays on screen. */
export const PERMISSION_REQUEST_TOAST_LIFETIME_SECONDS = [15, 30, 60, 120, 300] as const;
export type PermissionRequestToastLifetimeSeconds =
  (typeof PERMISSION_REQUEST_TOAST_LIFETIME_SECONDS)[number];
/** What happens when that toast times out: `wait` sends nothing. */
export const PERMISSION_REQUEST_TIMEOUT_ACTIONS = ["wait", "decline", "accept"] as const;
export type PermissionRequestTimeoutAction = (typeof PERMISSION_REQUEST_TIMEOUT_ACTIONS)[number];

/** Client-only notification preferences. */
export const NotificationClientSettingsFields = {
  enableTaskCompletionToasts: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.sync(() => true)),
  ),
  enableSystemTaskCompletionNotifications: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.sync(() => true)),
  ),
  permissionRequestToastLifetimeSeconds: Schema.Literals(
    PERMISSION_REQUEST_TOAST_LIFETIME_SECONDS,
  ).pipe(Schema.withDecodingDefault(Effect.sync(() => 15 as const))),
  permissionRequestTimeoutAction: Schema.Literals(PERMISSION_REQUEST_TIMEOUT_ACTIONS).pipe(
    Schema.withDecodingDefault(Effect.sync(() => "wait" as const)),
  ),
};
