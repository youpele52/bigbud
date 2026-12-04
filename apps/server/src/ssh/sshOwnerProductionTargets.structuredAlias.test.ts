import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  descriptorServesTarget,
  resolveProductionTargetDescriptor,
  SshOwnerTargetRefusal,
} from "./sshOwnerProductionTargets.ts";

// A structured id whose host is a declared ssh_config alias, as the workspace dialog saves an
// SSH-config host: `ssh:host=<alias>&auth=...&transport=...`. Synthetic homes only.
const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function home(config: string) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "bbalias")));
  homes.push(root);
  await mkdir(path.join(root, ".ssh"), { mode: 0o700 });
  for (const [name, contents] of [
    ["config", config],
    ["known_hosts", ""],
    ["id_box", "k"],
  ] as const) {
    await writeFile(path.join(root, ".ssh", name), contents, "utf8");
    await chmod(path.join(root, ".ssh", name), 0o600);
  }
  return root;
}

const CONFIG = [
  "Host jump",
  "  HostName 127.0.0.2",
  "  User hop",
  "  IdentityFile ~/.ssh/id_box",
  "Host box",
  "  HostName localhost",
  "  User dev",
  "  IdentityFile ~/.ssh/id_box",
  "Host routed",
  "  HostName 10.0.0.9",
  "  User ops",
  "  Port 2201",
  "  ProxyJump jump",
  "  IdentityFile ~/.ssh/id_box",
  "Host agentbox",
  "  HostName localhost",
  "  User dev",
  "  IdentityAgent ~/.ssh/agent.sock",
  "",
].join("\n");

const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("expected a typed refusal");
    },
    (error: unknown) => error,
  );

describe("structured targets naming a declared SSH config alias", () => {
  it("resolves the dialog's key-mode form through the alias on both transports", async () => {
    const root = await home(CONFIG);
    for (const transport of ["direct-ssh", "agent"]) {
      const targetId = `ssh:host=box&auth=ssh-key&transport=${transport}`;
      const descriptor = await resolveProductionTargetDescriptor(targetId, { home: root });
      // The alias's HostName is dialled, never the alias name itself.
      expect(descriptor).toEqual({
        targetId: "box",
        kind: "alias",
        host: "localhost",
        port: 22,
        user: "dev",
        authMode: "key",
        identityFile: path.join(root, ".ssh/id_box"),
        knownHostsFile: path.join(root, ".ssh/known_hosts"),
      });
      expect(descriptorServesTarget(descriptor, targetId)).toBe(true);
      expect(descriptorServesTarget(descriptor, "ssh:box")).toBe(true);
    }
    // No auth parameter at all is key mode too.
    await expect(
      resolveProductionTargetDescriptor("ssh:host=box", { home: root }),
    ).resolves.toMatchObject({ kind: "alias", targetId: "box", host: "localhost" });
  });

  it("keeps a jump-routed alias's route for key and password modes", async () => {
    const root = await home(CONFIG);
    for (const auth of ["ssh-key", "password"] as const) {
      const targetId = `ssh:host=routed&auth=${auth}&transport=direct-ssh`;
      const descriptor = await resolveProductionTargetDescriptor(targetId, { home: root });
      expect(descriptor).toMatchObject({
        targetId: "routed",
        kind: "alias",
        host: "10.0.0.9",
        port: 2201,
        user: "ops",
        authMode: auth === "password" ? "password" : "key",
        identityFile: auth === "password" ? "" : path.join(root, ".ssh/id_box"),
      });
      expect(descriptorServesTarget(descriptor, targetId)).toBe(true);
    }
  });

  it("resolves an agent-only alias named by a structured key id as an agent descriptor", async () => {
    const root = await home(CONFIG);
    const targetId = "ssh:host=agentbox&auth=ssh-key&transport=agent";
    const descriptor = await resolveProductionTargetDescriptor(targetId, { home: root });
    expect(descriptor).toMatchObject({ kind: "alias", authMode: "agent", identityFile: "" });
    expect(descriptorServesTarget(descriptor, targetId)).toBe(true);
  });

  it("admits explicit fields equal to the alias's own as the alias", async () => {
    const root = await home(CONFIG);
    const targetId = "ssh:host=routed&user=ops&port=2201&auth=ssh-key&transport=agent";
    const descriptor = await resolveProductionTargetDescriptor(targetId, { home: root });
    expect(descriptor).toMatchObject({ kind: "alias", targetId: "routed" });
    expect(descriptorServesTarget(descriptor, targetId)).toBe(true);
  });

  it("lets explicit user, port and key win over a direct alias", async () => {
    const root = await home(CONFIG);
    const targetId = "ssh:host=box&user=root&port=2222&keyPath=~/.ssh/id_other&auth=ssh-key";
    const descriptor = await resolveProductionTargetDescriptor(targetId, { home: root });
    expect(descriptor).toEqual({
      targetId,
      kind: "structured",
      // Still the alias's HostName: the alias name is not a DNS name.
      host: "localhost",
      port: 2222,
      user: "root",
      authMode: "key",
      identityFile: path.join(root, ".ssh/id_other"),
      knownHostsFile: path.join(root, ".ssh/known_hosts"),
    });
    expect(descriptorServesTarget(descriptor, targetId)).toBe(true);
    // The alias descriptor never serves an overriding id.
    const alias = await resolveProductionTargetDescriptor("ssh:box", { home: root });
    expect(descriptorServesTarget(alias, targetId)).toBe(false);
    expect(descriptorServesTarget(alias, "ssh:host=box&user=root")).toBe(false);
    expect(descriptorServesTarget(alias, "ssh:host=box&auth=password")).toBe(false);
    // A single override keeps the config's other values.
    await expect(
      resolveProductionTargetDescriptor("ssh:host=box&port=2200&auth=password", { home: root }),
    ).resolves.toMatchObject({
      kind: "structured",
      host: "localhost",
      port: 2200,
      user: "dev",
      authMode: "password",
    });
  });

  it("refuses an override of a jump-routed alias with a plain message", async () => {
    const root = await home(CONFIG);
    for (const id of [
      "ssh:host=routed&user=root&auth=ssh-key",
      "ssh:host=routed&port=22&auth=password",
      "ssh:host=routed&keyPath=/k&auth=ssh-key",
    ]) {
      const error = await refusal(resolveProductionTargetDescriptor(id, { home: root }));
      expect(error).toBeInstanceOf(SshOwnerTargetRefusal);
      expect((error as SshOwnerTargetRefusal).reason).toBe("alias-override");
      expect((error as Error).message).toMatch(/jump host or proxy command/u);
      expect((error as Error).message).not.toMatch(/alias-override|owner/u);
    }
  });

  it("leaves a structured host that no Host line declares as a structured DNS target", async () => {
    const root = await home(CONFIG);
    const targetId = "ssh:host=other.example.internal&user=dev&keyPath=~/.ssh/id_box";
    await expect(
      resolveProductionTargetDescriptor(targetId, { home: root }),
    ).resolves.toMatchObject({ targetId, kind: "structured", host: "other.example.internal" });
  });
});
