import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Effect } from "effect";
import { expect, it } from "vitest";

import { startSshOwnerClientOwner } from "./sshOwnerClient.client.ts";
import {
  picker,
  sshOwnerClientOptedIn,
  proofOptions,
  storageScope,
} from "./sshOwnerPickerProof.integration.testUtils.ts";
import { makeLoopbackPickerFixture } from "./sshPicker.loopback.fixture.ts";

const principal = "configured-ca-host";
const certAlgorithms = [
  "ssh-ed25519-cert-v01@openssh.com",
  "ecdsa-sha2-nistp256-cert-v01@openssh.com",
  "rsa-sha2-512-cert-v01@openssh.com",
  "rsa-sha2-256-cert-v01@openssh.com",
].join(",");

// U23 follow-up: ECDSA and RSA host-certificate authorities authenticate the
// real production-owner handshake. An RSA CA signs with SHA-2 (`rsa-sha2-512`);
// a SHA-1 (`ssh-rsa`) CA signature is refused by the owner's
// CASignatureAlgorithms before any credential is offered.
it.skipIf(process.platform !== "darwin" || !sshOwnerClientOptedIn)(
  "authenticates hosts certified by ECDSA and SHA-2 RSA CAs and refuses SHA-1 signatures",
  async () => {
    const fixture = await makeLoopbackPickerFixture();
    try {
      const alias = "proof-host-certificate-multi";
      const targetId = `ssh:${alias}`;
      const config = path.join(fixture.root, "cert-config");
      const caStore = path.join(fixture.root, "ca-pins");
      const cert = path.join(fixture.root, "host-key-cert.pub");
      const hostKey = path.join(fixture.root, "host-key.pub");
      const sshdConfig = path.join(fixture.root, "sshd_config");
      const originalServer = await readFile(sshdConfig, "utf8");
      const keygen = (args: string[]) =>
        execFileSync("/usr/bin/ssh-keygen", args, {
          env: fixture.env,
          cwd: fixture.root,
          timeout: 10_000,
          stdio: "ignore",
        });
      const makeCa = async (name: string, type: string, bits: string) => {
        const file = path.join(fixture.root, name);
        keygen(["-q", "-t", type, "-b", bits, "-N", "", "-f", file]);
        const record = (await readFile(`${file}.pub`, "utf8")).trim().split(" ").slice(0, 2);
        return { file, record: `@cert-authority ${principal} ${record.join(" ")}\n` };
      };
      const ecdsa = await makeCa("ca-ecdsa", "ecdsa", "384");
      const rsa = await makeCa("ca-rsa", "rsa", "3072");
      await writeFile(caStore, ecdsa.record, { mode: 0o600 });
      await writeFile(
        config,
        [
          `Host ${alias}`,
          `  HostName ${fixture.loopback}`,
          `  Port ${fixture.port}`,
          `  User ${fixture.user}`,
          `  HostKeyAlias ${principal}`,
          `  HostKeyAlgorithms ${certAlgorithms}`,
          `  IdentityFile ${fixture.identity}`,
          "  UserKnownHostsFile none",
          `  GlobalKnownHostsFile ${caStore}`,
          "",
        ].join("\n"),
        { mode: 0o600 },
      );
      const certify = async (ca: string, signature?: string) => {
        await fixture.stop();
        const sign = signature === undefined ? [] : ["-t", signature];
        keygen(["-q", "-s", ca, ...sign, "-I", "fixture-host", "-h", "-n", principal, hostKey]);
        await writeFile(sshdConfig, `${originalServer}\nHostCertificate ${cert}\n`);
        await fixture.start();
      };
      const options = await proofOptions(fixture);
      await storageScope(path.join(fixture.root, "certificate-multi.sqlite"), (sql) =>
        Effect.promise(async () => {
          const owner = await startSshOwnerClientOwner({
            ...options,
            sql,
            targetId,
            aliasConfig: { file: config, alias },
          });
          try {
            const list = picker(owner, fixture, targetId);
            for (const [ca, signature] of [
              [ecdsa, undefined],
              [rsa, "rsa-sha2-512"],
            ] as const) {
              await writeFile(caStore, ca.record);
              await certify(ca.file, signature);
              await expect(list()).resolves.toMatchObject({ path: fixture.folder });
            }
            // SHA-1 RSA CA signature: the handshake is refused, no key auth.
            await certify(rsa.file, "ssh-rsa");
            await expect(list()).rejects.toMatchObject({
              cause: { code: expect.stringMatching(/^(hostKeyChanged|transportLost)$/) },
            });
            // The restarted fixture sshd counts from zero: no key auth happened.
            expect(fixture.acceptedPublicKeys()).toBe(0);
            expect(await readFile(caStore, "utf8")).toBe(rsa.record);
          } finally {
            await owner.close();
          }
        }),
      );
    } finally {
      await fixture.dispose();
    }
  },
  120_000,
);
