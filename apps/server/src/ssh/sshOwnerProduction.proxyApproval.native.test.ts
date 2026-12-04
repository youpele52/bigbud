import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { expect, it } from "vitest";

import {
  LIVE_ALIAS,
  readExternalV2Target,
  withProductionV2Owner,
} from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";

// U27 step 4 live: an alias whose `ProxyCommand` is an nc-equivalent script runs only once
// approved; first-use host trust is observed through the approved command, and a changed
// script is a new approval. BIGBUD_TEST_U27_PROXY_TARGET names a reachable sshd (JSON as in
// sshOwnerProduction.jumpRoute.native.test.ts) and BIGBUD_TEST_U27_PROXY_SCRIPT the script
// (0755, in a private directory); the test writes and restores its nc-equivalent text.
const target = readExternalV2Target(process.env.BIGBUD_TEST_U27_PROXY_TARGET);
const script = process.env.BIGBUD_TEST_U27_PROXY_SCRIPT;
// Each run is logged beside the script, so the live evidence shows the command ran.
const ORIGINAL =
  "#!/bin/sh\n# U27 step 4 live: nc-equivalent ProxyCommand\n" +
  'echo "$$ $1 $2" >> "$(dirname "$0")/ran.log"\nexec /usr/bin/nc "$1" "$2"\n';

it.skipIf(target === undefined || script === undefined)(
  "approves an nc-equivalent ProxyCommand, trusts through it, and re-asks after it changes",
  async () => {
    const pins = mkdtempSync(path.join(homedir(), ".bb-u27-pins-"));
    writeFileSync(script!, ORIGINAL);
    const knownHostsFile = path.join(pins, "known_hosts");
    writeFileSync(knownHostsFile, "", { mode: 0o600 });
    try {
      const seen = await withProductionV2Owner(
        { ...target!, knownHostsFile },
        1,
        async ({ handle, targets }) => {
          const { descriptor, cwd } = targets[0]!;
          const bound = handle.target(descriptor, { signal: undefined });
          const approvals = handle.proxyApprovals!;
          const list = () =>
            bound.listRemoteFolders({ executionTargetId: descriptor.targetId, path: cwd } as never);
          // Nothing runs before approval: the alias does not even bind.
          await expect(list()).rejects.toMatchObject({ code: "proxyCommandApprovalRequired" });
          const first = await approvals.inspect(LIVE_ALIAS);
          expect(first).toMatchObject({ state: "required", kind: "proxyCommand" });
          expect(first.commandText).toBe(
            `${script} ${target!.host} ${target!.port}`.replace(script!, first.executablePath),
          );
          expect(await approvals.approve(first.challenge)).toMatchObject({ state: "clear" });
          // First use: the host key is observed through the approved command.
          await expect(list()).rejects.toMatchObject({ code: "trustRequired" });
          const trust = await bound.inspectTrust();
          if (trust.state !== "approvalRequired") throw new Error("expected a challenge");
          await bound.approveTrust(trust.challenge);
          const folders = await list();
          // A changed script (new digest) is refused until approved again.
          appendFileSync(script!, "# changed\n");
          await expect(list()).rejects.toMatchObject({ code: "proxyCommandChanged" });
          const changed = await approvals.inspect(LIVE_ALIAS);
          expect(changed).toMatchObject({ state: "changed", commandText: first.commandText });
          expect(changed.executableSha256).not.toBe(first.executableSha256);
          await approvals.approve(changed.challenge);
          const again = await list();
          const recorded = await approvals.list();
          return { first, folders, again, recorded, trustKey: trust.keyType };
        },
        {
          aliasFirstTarget: true,
          aliasExtraLines: [`ProxyCommand ${script} %h %p`],
        },
      );
      expect(seen.folders).toBeDefined();
      expect(seen.again).toBeDefined();
      expect(seen.recorded).toHaveLength(1);
      console.log(
        `U27 step 4 live: ${seen.first.executablePath} sha256 ${seen.first.executableSha256}, ` +
          `trusted ${seen.trustKey}, changed digest re-approved`,
      );
    } finally {
      rmSync(pins, { recursive: true, force: true });
      writeFileSync(script!, ORIGINAL);
    }
  },
  180_000,
);

const matchProbe = script && path.join(path.dirname(script), "on-route.sh");

it.skipIf(target === undefined || script === undefined)(
  "runs a config-changing Match exec only once approved, then its ProxyCommand",
  async () => {
    writeFileSync(script!, ORIGINAL);
    const output = await withProductionV2Owner(
      target!,
      1,
      async ({ handle, targets }) => {
        const { descriptor, cwd } = targets[0]!;
        const bound = handle.target(descriptor, { signal: undefined });
        const approvals = handle.proxyApprovals!;
        const list = () =>
          bound.listRemoteFolders({ executionTargetId: descriptor.targetId, path: cwd } as never);
        await expect(list()).rejects.toMatchObject({ code: "proxyCommandApprovalRequired" });
        const exec = await approvals.inspect(LIVE_ALIAS);
        expect(exec).toMatchObject({ state: "required", kind: "matchExec" });
        // Approving the Match exec runs it; its block's ProxyCommand is the next approval.
        const next = await approvals.approve(exec.challenge);
        expect(next).toMatchObject({ state: "required", kind: "proxyCommand" });
        expect(await approvals.approve(next.challenge)).toMatchObject({ state: "clear" });
        return { folders: await list(), exec: exec.commandText };
      },
      {
        aliasFirstTarget: true,
        aliasExtraLines: [
          `Match originalhost ${LIVE_ALIAS} exec "${matchProbe} %n"`,
          `ProxyCommand ${script} %h %p`,
        ],
      },
    );
    expect(output.folders).toBeDefined();
    expect(output.exec).toContain(`on-route.sh ${LIVE_ALIAS}`);
  },
  180_000,
);
