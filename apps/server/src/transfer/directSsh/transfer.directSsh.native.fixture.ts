import { createHash } from "node:crypto";

import {
  readExternalV2Target,
  withProductionV2Owner,
} from "../../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import { registerSshOwnerProductionOwner } from "../../ssh/sshOwnerProductionRegistry.ts";
import { unlockProductionCredential } from "../../ssh/sshOwnerProductionCredential.ts";
import type { TransferExecutionOptions } from "../transferExecution.ts";
import { runDirectSshExecution } from "./execution.ts";

// Opt in only through the dedicated A8-2 runner. Target JSON never contains credentials.
const external = readExternalV2Target(process.env.BIGBUD_TEST_C06_EXTERNAL_TARGET);
const password = process.env.BIGBUD_TEST_C06_PASSWORD;
const passphrase = process.env.BIGBUD_TEST_C06_PASSPHRASE;
export const enabled =
  process.env.BIGBUD_TEST_DIRECT_SSH_TRANSFER === "1" && external !== undefined;
export const noSha256sum = process.env.BIGBUD_TEST_DIRECT_SSH_NO_SHA256SUM === "1";

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export interface NativeTransferContext {
  readonly root: string;
  readonly targetId: string;
  readonly runExecution: (options: TransferExecutionOptions) => Promise<void>;
  readonly freshBoundTarget: () => SshOwnerClientWorkspaceClient;
  readonly uploadBeginIds: string[];
}

export async function runNativeTests(
  test: (owner: SshOwnerClientWorkspaceClient, context: NativeTransferContext) => Promise<void>,
): Promise<void> {
  await withProductionV2Owner(external!, 1, async ({ handle, targets }) => {
    const { descriptor, cwd: root } = targets[0]!;
    const owner = handle.target(descriptor, { signal: undefined });
    const credential = await owner.inspectCredential();
    if (!credential.unlocked && credential.credential !== "none") {
      const kind = credential.credential;
      if (kind !== "password" && kind !== "keyPassphrase") {
        throw new Error("Direct SSH test target requires an unsupported SSH credential.");
      }
      const secretText = kind === "password" ? password : passphrase;
      if (!secretText)
        throw new Error(
          "Run this suite using scripts/runA8-2.ts; credentials are prompted securely.",
        );
      const secret = Buffer.from(secretText, "utf8");
      const unlocked = await unlockProductionCredential(owner, kind, secret);
      secret.fill(0);
      if (!unlocked.unlocked) throw new Error("Direct SSH test credential was not accepted.");
    }
    const trust = await owner.inspectTrust();
    if (trust.state === "approvalRequired") await owner.approveTrust(trust.challenge);
    const uploadBeginIds: string[] = [];
    const observedHandle = Object.assign(Object.create(handle) as typeof handle, {
      target: (...args: Parameters<typeof handle.target>) => {
        const bound = handle.target(...args);
        return Object.assign(Object.create(bound) as typeof bound, {
          workspacePatch: (request: Parameters<typeof bound.workspacePatch>[0]) => {
            if (request.step === "begin")
              uploadBeginIds.push(
                Buffer.from(request.uploadId ?? new Uint8Array()).toString("hex"),
              );
            return bound.workspacePatch(request);
          },
        });
      },
    });
    const unregister = registerSshOwnerProductionOwner({
      handle: observedHandle,
      descriptorFor: async () => descriptor,
    });
    try {
      await test(owner, {
        root,
        targetId: descriptor.targetId,
        runExecution: (options) => runDirectSshExecution(options),
        freshBoundTarget: () => handle.target(descriptor, { signal: undefined }),
        uploadBeginIds,
      });
    } finally {
      unregister();
    }
  });
}
