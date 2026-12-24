import { Context } from "effect";

import type { ProviderAdapterError } from "../../Errors.ts";
import type { ProviderAdapterShape } from "../ProviderAdapter.ts";

export interface CliProxyAdapterShape extends ProviderAdapterShape<ProviderAdapterError> {
  readonly provider: "cliProxy";
}

export class CliProxyAdapter extends Context.Service<CliProxyAdapter, CliProxyAdapterShape>()(
  "bigbud/provider/Services/CliProxyAdapter",
) {}
