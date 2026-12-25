import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@bigbud/contracts/core/settings.ts";
import type { MomentsMode } from "@bigbud/contracts/core/settings.moments";
import type { Moment } from "@bigbud/contracts/moments/feed";
import type { MomentsPoolEvent } from "@bigbud/contracts/server/rpc.moments";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { StrictMode, type ReactNode } from "react";
import { render } from "vitest-browser-react";

import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { setServerConfigSnapshot } from "../../rpc/serverState";
import { createGreetingServerConfig } from "../chat/common/ChatGreeting.integration.fixture";
import { ChatGreetingMoment } from "./ChatGreetingMoment";
import { ChatGreetingMomentSlot } from "./ChatGreetingMomentSlot";
import { resetMomentsPoolForTests } from "./momentsPool.store";

export const MOMENT_THREAD_ID = ThreadId.make("moment-thread");

const utc = (date: Date) => `${date.toISOString().slice(0, 19)}Z`;

/** A moment whose window contains the real current time. */
export function liveMoment(id: string, overrides: Partial<Moment> = {}): Moment {
  const now = Date.now();
  return {
    id,
    slot: "home",
    window: {
      from: utc(new Date(now - 86_400_000)),
      to: utc(new Date(now + 86_400_000)),
      timezone: "utc",
    },
    message: { title: `Moment ${id}`, body: "A short note." },
    effect: { preset: "snow", intensity: "low" },
    ornament: { preset: "santa-hat", anchor: "logo" },
    ...overrides,
  };
}

let pushPool: ((event: MomentsPoolEvent) => void) | null = null;
export let poolSubscriptions = 0;

/**
 * Replaces the server subscription with one that serves `moments` now (or, when `deferred`, only
 * on the first `updatePool`) and on each `updatePool`.
 */
export function installMomentsPool(moments: readonly Moment[], { deferred = false } = {}): void {
  poolSubscriptions = 0;
  resetMomentsPoolForTests((listener) => {
    poolSubscriptions += 1;
    pushPool = listener;
    if (!deferred) listener({ moments: [...moments] });
    return () => {
      pushPool = null;
    };
  });
}

/** A server that cannot serve the pool (older server or no transport). */
export function installUnavailablePool(): void {
  resetMomentsPoolForTests((_listener, onUnavailable) => {
    onUnavailable();
    return () => undefined;
  });
}

export function updatePool(moments: readonly Moment[]): void {
  pushPool?.({ moments: [...moments] });
}

export function setMomentsMode(mode: MomentsMode): void {
  const config = createGreetingServerConfig();
  setServerConfigSnapshot({
    ...config,
    settings: { ...DEFAULT_SERVER_SETTINGS, ...config.settings, moments: mode },
  });
}

export interface RenderMomentHostOptions {
  readonly slot?: boolean;
  /** The pick's randomness; defaults to always the first candidate. */
  readonly random?: () => number;
  readonly strict?: boolean;
}

/** Renders `content` on `/$threadId` (plus a settings route) with the desktop moment slot. */
export async function renderMomentHost(
  content: () => ReactNode,
  { slot = true, random = () => 0, strict = false }: RenderMomentHostOptions = {},
) {
  const SeededMoment = () => <ChatGreetingMoment random={random} />;
  const root = createRootRoute();
  const chat = createRoute({
    getParentRoute: () => root,
    path: "/$threadId",
    component: () => (
      <div data-testid="moment-host" style={{ width: 640, height: 400 }}>
        {slot ? (
          <ChatGreetingMomentSlot value={SeededMoment}>{content()}</ChatGreetingMomentSlot>
        ) : (
          content()
        )}
      </div>
    ),
  });
  const settings = createRoute({
    getParentRoute: () => root,
    path: "/settings/appearance",
    component: () => <div data-testid="settings-appearance" />,
  });
  const router = createRouter({
    routeTree: root.addChildren([chat, settings]),
    history: createMemoryHistory({ initialEntries: [`/${MOMENT_THREAD_ID}`] }),
  });
  const app = (
    <AppAtomRegistryProvider>
      <RouterProvider router={router} />
    </AppAtomRegistryProvider>
  );
  const screen = await render(strict ? <StrictMode>{app}</StrictMode> : app);
  return { router, screen };
}

export const banner = () => document.querySelector<HTMLElement>("[data-moment-banner]");
export const layer = () => document.querySelector<HTMLElement>("[data-moment-layer]");
