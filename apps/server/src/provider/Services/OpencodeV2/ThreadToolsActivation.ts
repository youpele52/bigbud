import * as Context from "effect/Context";
import type { V2ThreadToolsActivation } from "../../Layers/OpencodeV2/PluginSetup.activation.ts";

export class ThreadToolsActivation extends Context.Service<
  ThreadToolsActivation,
  V2ThreadToolsActivation
>()("bigbud/provider/OpencodeV2/ThreadToolsActivation") {}
