import { Context } from "effect";

import type { ServerProviderShape } from "../ServerProvider.ts";

export class CliProxyProvider extends Context.Service<CliProxyProvider, ServerProviderShape>()(
  "bigbud/provider/Services/CliProxyProvider",
) {}
