import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ServiceMap from "effect/ServiceMap";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { createDispatcher, type DeliveryHandler } from "./dispatcher.ts";
import { nativeWorker } from "./native.ts";

type Handlers = Readonly<Record<string, DeliveryHandler>>;
export interface DeliveryRuntimeShape {
  register: (
    owner: string,
    handlers: Handlers,
    onError: () => void,
    canPump: () => boolean,
  ) => () => Promise<void>;
}
export class DeliveryRuntime extends ServiceMap.Service<DeliveryRuntime, DeliveryRuntimeShape>()(
  "bigbud/delivery/Runtime",
) {}

export const DeliveryLive = Layer.effect(
  DeliveryRuntime,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const worker = nativeWorker("bigbud-delivery");
    const owners = new Map<string, () => Promise<void>>();
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        await Promise.allSettled([...owners.values()].map((stop) => stop()));
        worker.close();
      }),
    );
    const register: DeliveryRuntimeShape["register"] = (owner, handlers, onError, canPump) => {
      if (owners.has(owner)) throw new Error("Delivery owner already registered");
      const dispatcher = createDispatcher(sql, owner, worker.request);
      const pump = () => {
        if (canPump()) void dispatcher.pump(handlers).catch(onError);
      };
      const timer = setInterval(pump, 5000);
      timer.unref();
      const stop = async () => {
        if (owners.get(owner) !== stop) return;
        clearInterval(timer);
        owners.delete(owner);
        await dispatcher.release();
      };
      owners.set(owner, stop);
      pump();
      return stop;
    };
    return { register };
  }),
);
