/**
 * AntigravityAdapter - `agy acp` implementation of the generic provider adapter contract.
 *
 * Shape/tag declaration only; the implementation lives in provider/Layers/Antigravity.
 *
 * @module AntigravityAdapter
 */
import { Context } from "effect";

import type { ProviderAdapterError } from "../../Errors.ts";
import type { ProviderAdapterShape } from "../ProviderAdapter.ts";

export interface AntigravityAdapterShape extends ProviderAdapterShape<ProviderAdapterError> {
  readonly provider: "antigravity";
}

export class AntigravityAdapter extends Context.Service<
  AntigravityAdapter,
  AntigravityAdapterShape
>()("bigbud/provider/Services/AntigravityAdapter") {}
