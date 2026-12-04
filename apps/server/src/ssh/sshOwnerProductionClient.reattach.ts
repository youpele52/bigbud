import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.ts";
import type { SshOwnerClientOwner } from "./sshOwnerClient.client.session.types.ts";
import { SshOwnerClientError } from "./sshOwnerProductionClient.errors.ts";
import {
  attachSshOwnerProduction,
  classifyStartupError,
  type SshOwnerAttachmentDescriptor,
} from "./sshOwnerProductionClient.launch.ts";
import type { StartSshOwnerProductionInput } from "./sshOwnerProductionClient.ts";
import { parseSshOwnerProfileBinding } from "./sshOwnerProductionProfile.ts";

/**
 * Attach to the profile's live owner, never spawning. `undefined` means no listener
 * (the descriptor is stale, so the caller may spawn); `"artifact-mismatch"` means the
 * owner belongs to another install path or build, refused typed and retires itself.
 *
 * @module sshOwnerProductionClient.reattach
 */
const clientError = (failure: SshOwnerClientError["failure"], message: string, cause?: unknown) =>
  new SshOwnerClientError(failure, message, cause);

export async function tryAttachSshOwnerProduction(
  input: Pick<StartSshOwnerProductionInput, "facts" | "sql" | "freshLoginOnly">,
  descriptor: SshOwnerAttachmentDescriptor,
  expectedArtifactIdentity: Uint8Array,
  refuseMatchingArtifact = false,
): Promise<SshOwnerClientOwner | undefined | "artifact-mismatch"> {
  try {
    return await attachSshOwnerProduction({
      expectedArtifactIdentity,
      ...(refuseMatchingArtifact ? { refuseMatchingArtifact: true } : {}),
      profileBinding: input.facts.profileBinding,
      profileScope: input.facts.stateDirectory,
      ...(input.facts.target === undefined ? {} : { targetId: input.facts.target.targetId }),
      sql: input.sql,
      descriptor,
      ...(input.freshLoginOnly ? { freshLoginOnly: true } : {}),
    });
  } catch (cause) {
    const code = cause instanceof SshOwnerClientOwnerError ? cause.code : "";
    // No listener: the descriptor is stale. Only then may this backend spawn.
    if (code === "ownerUnavailable") return undefined;
    // Another install path or build: the owner refused typed and retires itself.
    if (code === "ownerArtifactMismatch") return "artifact-mismatch";
    if (code === "profileMismatch") {
      throw clientError(
        "profile-mismatch",
        "The live SSH owner reported a different profile binding; refusing the attachment.",
        cause,
      );
    }
    if (code === "operationDenied") {
      throw clientError(
        "attachment-refused",
        "A live SSH owner refused this profile's attachment capability; refusing to spawn a second owner.",
        cause,
      );
    }
    if (code === "invalidOperands") {
      throw clientError(
        "attachment-invalid",
        "The SSH owner attachment endpoint failed its private-path checks.",
        cause,
      );
    }
    throw classifyStartupError(cause);
  }
}

const foreignProfile = (cause?: unknown) =>
  clientError(
    "profile-mismatch",
    "The SSH owner attach descriptor belongs to a different profile; refusing to adopt it.",
    cause,
  );

/**
 * A descriptor recorded under another binding still names this profile's own private
 * socket: an earlier binding derivation, or one written before a reboot. Authenticate
 * with the binding it records instead of refusing outright. No listener means the
 * descriptor is stale (the caller clears it and spawns); an owner from another build
 * refuses typed and retires. A live owner of this same build is refused before any
 * hello, so it never rebinds or reconciles, and is never adopted. An owner that rejects
 * the recorded binding is a typed refusal.
 */
export async function tryAttachForeignBindingOwner(
  input: Pick<StartSshOwnerProductionInput, "facts" | "sql" | "freshLoginOnly">,
  descriptor: SshOwnerAttachmentDescriptor,
  expectedArtifactIdentity: Uint8Array,
): Promise<undefined | "artifact-mismatch"> {
  // An unreadable binding cannot authenticate; the zero digest only tells a stale
  // descriptor (no listener) from a live owner, which then refuses the proof. That owner
  // cannot be asked to retire, so the refusal says how to recover.
  const parsed = parseSshOwnerProfileBinding(descriptor.profileBinding)?.digest;
  let attached: Awaited<ReturnType<typeof tryAttachSshOwnerProduction>>;
  try {
    attached = await tryAttachSshOwnerProduction(
      { ...input, facts: { ...input.facts, profileBinding: parsed ?? Buffer.alloc(32) } },
      descriptor,
      expectedArtifactIdentity,
      true,
    );
  } catch (cause) {
    if (!(cause instanceof SshOwnerClientError) || cause.failure !== "attachment-refused") {
      throw cause;
    }
    throw parsed === undefined
      ? clientError(
          "attachment-invalid",
          "The SSH owner attach descriptor is unreadable while its owner is still running. Quit bigbud, then start it again.",
          cause,
        )
      : foreignProfile(cause);
  }
  if (attached === undefined || attached === "artifact-mismatch") return attached;
  // Defence in depth: an owner that got past the probe is still never adopted.
  await attached.close().catch(() => undefined);
  throw foreignProfile();
}
