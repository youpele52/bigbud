import type { V2ConfigPolicy } from "./NativeCompatibility.policy.actions.ts";
import type { V2RuntimeSession } from "./Runtime.types.ts";
import { v2Request } from "./Client.ts";
import { V2_CODING_SHARED_PERMISSION } from "./Coding.tools.ts";
import { readV2ApprovalPolicy } from "./Coding.approval.ts";
import {
  v2ObservedConfigPolicyStatements,
  v2ObservedToolRequiresApproval,
} from "./PluginSetup.policy.native.ts";

/** OpenCode `experimental.tool.auto` policies for one coding owner, read at most once per admitted
 * turn so automatic actions do not pay a config round trip each. A failed read is never cached and
 * never auto-approves: the action falls back to a once-only prompt instead of failing outright. */
export class V2CodingPolicy {
  private cached:
    | { readonly turn: string; readonly policies: readonly V2ConfigPolicy[] }
    | undefined;
  constructor(private readonly session: V2RuntimeSession) {}

  async requiresApproval(turn: string, action: string, signal: AbortSignal) {
    let policies = this.cached?.turn === turn ? this.cached.policies : undefined;
    if (!policies) {
      const { client } = this.session.lease.process;
      policies = await readV2ApprovalPolicy(signal, async () =>
        v2ObservedConfigPolicyStatements(
          await v2Request(
            "canonical coding policy",
            (abort) =>
              client.config.get({ location: this.session.native.location }, { signal: abort }),
            { signal, timeoutMs: 5000 },
          ),
        ),
      );
      if (!policies) return true;
      this.cached = { turn, policies };
    }
    const observed = policies;
    return [V2_CODING_SHARED_PERMISSION, `bigbud_${action}`].some((identity) =>
      v2ObservedToolRequiresApproval(observed, identity),
    );
  }
}
