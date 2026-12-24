import * as ConfigProvider from "effect/ConfigProvider";
import type * as Layer from "effect/Layer";

/**
 * Environment config that keeps `NAME=""` as an explicit empty value.
 *
 * Effect 4.2's default provider treats empty strings as missing, which would
 * silently turn a set-but-empty setting into "not configured" (for example the
 * mobile gateway credential, which must fail closed when it is set but empty).
 * This keeps the pre-4.2 semantics bigbud's configuration was written for.
 */
export const envConfigProvider = (env?: Record<string, string>): ConfigProvider.ConfigProvider =>
  ConfigProvider.fromEnv({ ...(env === undefined ? {} : { env }), preserveEmptyStrings: true });

/** Installs {@link envConfigProvider} as the ambient config provider. */
export const envConfigProviderLayer = (env?: Record<string, string>): Layer.Layer<never> =>
  ConfigProvider.layer(envConfigProvider(env));
