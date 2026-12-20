import { Stream } from "effect";
import { describe, expect, it, vi } from "vitest";

import { getWsConnectionStatus } from "./wsConnectionState";
import {
  MockWebSocket,
  createTransport,
  getSocket,
  registerTestHooks,
  waitFor,
} from "./wsTransport.test.helpers";
import { WsTransport } from "./wsTransport";

const sockets: MockWebSocket[] = [];
const transports: WsTransport[] = [];
registerTestHooks(sockets, transports);

describe("WsTransport lifecycle handlers", () => {
  it("composes custom lifecycle handlers with default websocket state tracking", async () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();
    const transport = createTransport(transports, "ws://localhost:3020", {
      onOpen,
      onClose,
    });

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    const socket = getSocket(sockets);
    socket.open();

    await waitFor(() => {
      expect(onOpen).toHaveBeenCalledOnce();
      expect(getWsConnectionStatus()).toMatchObject({
        hasConnected: true,
        phase: "connected",
      });
    });

    socket.close(1012, "service restart");

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledWith({
        code: 1012,
        reason: "service restart",
      });

      const status = getWsConnectionStatus();
      expect(status.closeReason).toBe("service restart");
      expect(status.hasConnected).toBe(true);
      expect(["disconnected", "connecting"]).toContain(status.phase);
    }, 2_000);

    await transport.dispose();
  });
});

describe("WsTransport disconnect logging", () => {
  it("logs a transport disconnect once even when multiple subscriptions fail together", async () => {
    const transport = createTransport(transports, "ws://localhost:3020");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const unsubscribeA = transport.subscribe(
      () => Stream.fail(new Error("SocketCloseError: 1006")),
      vi.fn(),
      { retryDelay: 10 },
    );
    const unsubscribeB = transport.subscribe(
      () => Stream.fail(new Error("SocketCloseError: 1006")),
      vi.fn(),
      { retryDelay: 10 },
    );

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    getSocket(sockets).open();

    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalledTimes(1);
    });
    expect(warnSpy).toHaveBeenCalledWith("WebSocket RPC subscription disconnected", {
      category: "subscription_failure",
    });

    unsubscribeA();
    unsubscribeB();
    await transport.dispose();
  });
});

describe("WsTransport dispose ordering", () => {
  it("closes the client scope on the transport runtime before disposing the runtime", async () => {
    const callOrder: string[] = [];
    let resolveClose!: () => void;
    const closePromise = new Promise<void>((resolve) => {
      resolveClose = resolve;
    });

    const closeScope = vi.fn(async () => {
      callOrder.push("close:start");
      await closePromise;
      callOrder.push("close:done");
    });
    const runtime = {
      dispose: vi.fn(async () => {
        callOrder.push("runtime:dispose");
      }),
    };
    const readinessController = new AbortController();
    const retire = vi.fn();
    readinessController.signal.addEventListener("abort", retire);
    const transport = {
      disposed: false,
      scope: { dispose: () => callOrder.push("owner:dispose") },
      disposalController: new AbortController(),
      subscriptionControllers: new Set<AbortController>(),
      session: {
        clientScope: {} as never,
        closeScope,
        runtime,
        readinessController,
      },
    } as unknown as WsTransport;

    const disposePromise = WsTransport.prototype.dispose.call(transport);

    expect(closeScope).toHaveBeenCalledTimes(1);
    expect(runtime.dispose).not.toHaveBeenCalled();
    expect((transport as unknown as { disposed: boolean }).disposed).toBe(true);

    resolveClose();
    await disposePromise;

    await waitFor(() => {
      expect(runtime.dispose).toHaveBeenCalledTimes(1);
    });

    expect(callOrder).toEqual(["close:start", "close:done", "runtime:dispose", "owner:dispose"]);
    await WsTransport.prototype.dispose.call(transport);
    expect(retire).toHaveBeenCalledTimes(1);
    expect(closeScope).toHaveBeenCalledTimes(1);
  });
});
