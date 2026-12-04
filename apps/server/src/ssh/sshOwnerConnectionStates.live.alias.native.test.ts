import { copyFile, mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";

import { expect, it } from "vitest";

import { withProductionV2Owner } from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import { tagDescriptorRuntimeId } from "./sshConnectionStates.ts";
import {
  codeOf,
  enabled,
  record,
  startPrivateSshd,
} from "./sshOwnerConnectionStates.live.fixture.ts";
import {
  descriptorServesTarget,
  resolveProductionTargetDescriptor,
} from "./sshOwnerProductionTargets.ts";

/**
 * Live run (see `sshOwnerConnectionStates.live.fixture.ts`): the workspace dialog saves an
 * SSH-config host as `ssh:host=<alias>&auth=ssh-key&transport=...`. Against a real owner and a
 * private loopback sshd, with a synthetic home whose config declares the alias with
 * `HostName localhost`, that id must reach the host through the alias; the structured
 * descriptor the server used to send fails as `targetHostUnresolved`.
 */
const ALIAS = "bb-live-config-alias";

it.skipIf(!enabled)(
  "a structured id naming a config alias reaches the host through the alias",
  { timeout: 120_000 },
  async () => {
    const dir = `${process.env.BIGBUD_TEST_SSH_OWNER_LIVE_DIR!}-alias`;
    const sshd = await startPrivateSshd(dir, false, undefined, ["127.0.0.1", "::1"]);
    const dialogId = `ssh:host=${ALIAS}&auth=ssh-key&transport=direct-ssh`;
    const home = path.join(dir, "home");
    await withProductionV2Owner(
      sshd.target,
      1,
      async ({ handle, targets }) => {
        const { descriptor, cwd } = targets[0]!;
        expect(descriptor).toMatchObject({ kind: "alias", targetId: ALIAS, host: "localhost" });
        expect(descriptorServesTarget(descriptor, dialogId)).toBe(true);
        // The agent transport names the same owner target.
        const agentId = dialogId.replace("direct-ssh", "agent");
        const ownHome = await realpath(home);
        expect(await resolveProductionTargetDescriptor(agentId, { home: ownHome })).toEqual(
          descriptor,
        );

        // The descriptor the server sent before the fix: the alias as a DNS name.
        const structured = handle.target(
          tagDescriptorRuntimeId(
            { ...descriptor, kind: "structured", targetId: dialogId, host: ALIAS },
            dialogId,
          ),
          { signal: undefined },
        );
        const before = await structured.inspectTrust().then(() => "ok", codeOf);
        await record({ kind: "alias-structured", outcome: before });
        expect(before).toBe("targetHostUnresolved");

        const bound = handle.target(tagDescriptorRuntimeId({ ...descriptor }, dialogId), {
          signal: undefined,
        });
        const trust = await bound.inspectTrust();
        if (trust.state === "approvalRequired") await bound.approveTrust(trust.challenge);
        // As production does (`sshOwnerProductionPicker`): the bound target's own id.
        const listed = await bound
          .listRemoteFolders({ executionTargetId: bound.targetId, path: cwd })
          .then(() => "ok", codeOf);
        await record({ kind: "alias-resolved", outcome: listed });
        expect(listed).toBe("ok");
      },
      {
        aliasFirstTarget: true,
        aliasWriter: async (_root, target) => {
          const ssh = path.join(home, ".ssh");
          await mkdir(ssh, { recursive: true, mode: 0o700 });
          const real = await realpath(home);
          const identityFile = path.join(real, ".ssh", "identity");
          const knownHostsFile = path.join(real, ".ssh", "known_hosts");
          await copyFile(target.descriptor.identityFile, identityFile);
          await copyFile(target.descriptor.knownHostsFile, knownHostsFile);
          const config = path.join(real, ".ssh", "config");
          await writeFile(
            config,
            [
              `Host ${ALIAS}`,
              "  HostName localhost",
              `  Port ${target.descriptor.port}`,
              `  User ${target.descriptor.user}`,
              `  IdentityFile ${identityFile}`,
              "  IdentitiesOnly yes",
              `  UserKnownHostsFile ${knownHostsFile}`,
              "",
            ].join("\n"),
            { mode: 0o600 },
          );
          const descriptor = await resolveProductionTargetDescriptor(dialogId, { home: real });
          return { target: { ...target, descriptor }, config };
        },
      },
    );
  },
);
