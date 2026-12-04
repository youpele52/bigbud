import { agentControlWireCases } from "./v1.golden.agentControl.ts";
import { credentialWireCases } from "./v1.golden.credential.ts";
import { keyboardInteractiveWireCases } from "./v1.golden.keyboardInteractive.ts";
import { ownerShutdownWireCases } from "./v1.golden.ownerShutdown.ts";
import type { Message } from "./v1.golden.codec.ts";
import { gitUploadWireCases } from "./v1.golden.gitUpload.ts";
import { peerProductionWireCases } from "./v1.golden.peerProduction.ts";
import { remoteBackendWireCases } from "./v1.golden.remoteBackend.ts";
import { systemStatusWireCases } from "./v1.golden.systemStatus.ts";
import { trustedTargetsWireCases } from "./v1.golden.trustedTargets.ts";
import { jumpTrustWireCases } from "./v1.golden.jumpTrust.ts";
import { proxyApprovalWireCases } from "./v1.golden.proxyApproval.ts";

/**
 * Production per-target lease goldens (non-`proof_*` verbs), one spread per lane, so
 * `v1.golden.cases.ts` stays within the length limit. Add a new production lane here.
 */
export function productionLeaseWireCases(
  request: (tag: number, body: Message) => Message,
  reply: (tag: number, body: Message) => Message,
): Record<string, Message> {
  return {
    ...gitUploadWireCases(request, reply),
    ...remoteBackendWireCases(request, reply),
    ...peerProductionWireCases(request, reply),
    ...agentControlWireCases(request, reply),
    ...credentialWireCases(request, reply),
    ...keyboardInteractiveWireCases(request, reply),
    ...systemStatusWireCases(request, reply),
    ...ownerShutdownWireCases(request, reply),
    ...trustedTargetsWireCases(request, reply),
    ...jumpTrustWireCases(request, reply),
    ...proxyApprovalWireCases(request, reply),
  };
}
