import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { version } from "../../package.json" with { type: "json" };
import { desktopMobileIdentity } from "../mobile/desktopMobileIdentity.ts";
import { mobileGatewayAccess } from "../mobile/mobileGatewayCredential.ts";
import { remoteMobileDescriptor } from "../remote-backend/mobileDescriptor.ts";
import { BackendInstance } from "../startup/backendInstance.ts";
import { ServerRuntimeStartup } from "../startup/serverRuntimeStartup.ts";
import { ServerSettingsService } from "./serverSettings.ts";

const headers = { "cache-control": "no-store" };

export const desktopMobileHandshakeRoute = Layer.unwrap(
  Effect.gen(function* () {
    const owner = yield* Effect.serviceOption(BackendInstance);
    const read = Option.isSome(owner) ? desktopMobileIdentity(owner.value) : undefined;
    return HttpRouter.add(
      "GET",
      "/api/mobile/handshake",
      Effect.gen(function* () {
        const access = yield* mobileGatewayAccess;
        if (access === "forbidden")
          return HttpServerResponse.text("Forbidden", { status: 403, headers });
        const identity = read ? yield* Effect.tryPromise(read).pipe(Effect.option) : Option.none();
        if (Option.isNone(identity)) return HttpServerResponse.empty({ status: 503, headers });
        if (identity.value === null) return HttpServerResponse.empty({ status: 404, headers });
        const settings = yield* ServerSettingsService;
        const startup = yield* ServerRuntimeStartup;
        const request = yield* HttpServerRequest.HttpServerRequest;
        // Desktop forwarding is owned by Electron. Require the authenticated gateway hop
        // and its rebuilt HTTPS origin, never an untrusted forwarded header alone.
        const forwarded =
          request.headers["x-forwarded-proto"] === "https" &&
          !!request.headers.host &&
          request.headers["x-forwarded-host"] === request.headers.host;
        const ready =
          (access === "direct" || forwarded) &&
          (yield* startup.awaitCommandReady.pipe(Effect.timeout("1 second"), Effect.isSuccess));
        const capable =
          ready &&
          (yield* settings.getSettings.pipe(
            Effect.map((value) => value.mobileRemoteControl.enabled),
            Effect.orElseSucceed(() => false),
          ));
        return yield* HttpServerResponse.json(
          remoteMobileDescriptor(identity.value, version, capable),
          { headers },
        );
      }),
    );
  }),
);
