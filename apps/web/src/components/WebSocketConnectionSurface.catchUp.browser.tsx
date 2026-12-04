import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

interface Notice {
  readonly type?: string;
  readonly title?: string;
  readonly description?: string;
}

const mocks = vi.hoisted(() => ({
  add: vi.fn((_toast: Notice) => "catch-up-toast"),
  update: vi.fn((_id: unknown, _toast: Notice) => undefined),
  close: vi.fn((_id: unknown) => undefined),
}));
vi.mock("./ui/toast", () => ({
  toastManager: { add: mocks.add, update: mocks.update, close: mocks.close },
}));
vi.mock("../rpc/wsRpcClient", () => ({
  getWsRpcClient: () => ({
    reconnect: () => Promise.resolve(),
    reconnectNow: () => false,
    server: { ping: () => new Promise<never>(() => undefined) },
  }),
}));

import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import {
  resetOrchestrationDeliveryLifecycleForTests,
  setOrchestrationDeliveryCatchUp,
} from "../rpc/orchestrationDeliveryState";
import { resetWsConnectionStateForTests } from "../rpc/wsConnectionState";
import { CATCH_UP_TOAST_DELAY_MS } from "./WebSocketConnectionSurface.catchUp";
import { WebSocketConnectionCoordinator } from "./WebSocketConnectionSurface.coordinator";

const catchUpToasts = () =>
  mocks.add.mock.calls.map(([toast]) => toast).filter((toast) => toast.title === "Catching up");

async function renderCoordinator() {
  return render(
    <AppAtomRegistryProvider>
      <WebSocketConnectionCoordinator />
    </AppAtomRegistryProvider>,
  );
}

beforeEach(() => {
  resetWsConnectionStateForTests();
  resetOrchestrationDeliveryLifecycleForTests();
});
afterEach(() => {
  resetOrchestrationDeliveryLifecycleForTests();
  resetWsConnectionStateForTests();
  vi.clearAllMocks();
});

describe("catching up after a reconnect", () => {
  it("shows a blue catching-up toast while replay applies and closes it when caught up", async () => {
    await renderCoordinator();
    setOrchestrationDeliveryCatchUp({ fromSequence: 100, targetSequence: 1_300 });

    await vi.waitFor(() => expect(catchUpToasts()).toHaveLength(1));
    expect(catchUpToasts()[0]).toMatchObject({
      type: "loading",
      description: "Applying 1200 missed updates from the last applied event.",
    });

    setOrchestrationDeliveryCatchUp(null);
    await vi.waitFor(() => expect(mocks.close).toHaveBeenCalledWith("catch-up-toast"));
  });

  it("stays silent for a replay that finishes before the delay", async () => {
    await renderCoordinator();
    setOrchestrationDeliveryCatchUp({ fromSequence: 5, targetSequence: 6 });
    await new Promise((resolve) => setTimeout(resolve, CATCH_UP_TOAST_DELAY_MS / 4));
    setOrchestrationDeliveryCatchUp(null);
    await new Promise((resolve) => setTimeout(resolve, CATCH_UP_TOAST_DELAY_MS * 2));

    expect(catchUpToasts()).toEqual([]);
  });
});
