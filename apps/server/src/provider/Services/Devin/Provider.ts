import { Context } from "effect";

import type { ServerProviderShape } from "../ServerProvider.ts";

export interface DevinProviderShape extends ServerProviderShape {}

export class DevinProvider extends Context.Service<DevinProvider, DevinProviderShape>()(
  "bigcode/provider/Services/DevinProvider",
) {}
