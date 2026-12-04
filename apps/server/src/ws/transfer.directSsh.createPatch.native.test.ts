import { createHash, randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  readExternalV2Target,
  withProductionV2Owner,
  type ExternalV2Target,
} from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import {
  validateTargetDescriptor,
  type SshOwnerTargetDescriptorInput,
} from "../ssh/sshOwnerClient.codec.target.ts";
import type { SshOwnerClientBoundTarget } from "../ssh/sshOwnerClient.client.session.types.ts";
import { unlockProductionCredential } from "../ssh/sshOwnerProductionCredential.ts";

const external = readExternalV2Target(process.env.BIGBUD_TEST_C06_EXTERNAL_TARGET);
// Keep secrets separate from target JSON and remove them before owner startup.
let a8TestPassphrase = process.env.BIGBUD_TEST_C06_PASSPHRASE;
let a8TestPassword = process.env.BIGBUD_TEST_C06_PASSWORD;
delete process.env.BIGBUD_TEST_C06_PASSPHRASE;
delete process.env.BIGBUD_TEST_C06_PASSWORD;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest();

async function a8Step<T>(phase: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const code =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "string"
        ? ` (owner code: ${error.code})`
        : "";
    throw new Error(`A8-2 failed during ${phase}${code}.`, { cause: error });
  }
}

function externalDescriptorIssues(target: ExternalV2Target): ReadonlyArray<string> {
  const authMode = target.authMode ?? "key";
  const identityFile = authMode === "password" ? "" : target.identityFile;
  const defaults: SshOwnerTargetDescriptorInput = {
    targetId: "ssh:a8-2-preflight",
    kind: "structured",
    host: "example.com",
    port: 22,
    user: "test-user",
    authMode,
    identityFile: authMode === "password" ? "" : "/tmp/id_ed25519",
    knownHostsFile: "/tmp/known_hosts",
  };
  const descriptorFields =
    authMode === "password"
      ? (["host", "port", "user", "knownHostsFile"] as const)
      : (["host", "port", "user", "identityFile", "knownHostsFile"] as const);
  const issues: string[] = [];
  if (authMode !== "key" && authMode !== "password") issues.push("authMode");
  for (const field of descriptorFields) {
    const value: unknown = target[field];
    const expectedType = field === "port" ? "number" : "string";
    if (typeof value !== expectedType) {
      issues.push(field);
      continue;
    }
    const candidate = { ...defaults, [field]: value } as SshOwnerTargetDescriptorInput;
    try {
      validateTargetDescriptor(candidate);
    } catch {
      issues.push(field);
    }
  }
  if (authMode === "key" && target.identityFile === target.knownHostsFile) {
    issues.push("identityFile and knownHostsFile must differ");
  }
  const descriptor: SshOwnerTargetDescriptorInput = {
    targetId: `ssh:${new URLSearchParams({
      host: String(target.host),
      port: String(target.port),
      user: String(target.user),
      transport: "direct-ssh",
      ...(authMode === "password" ? { auth: "password" } : {}),
    })}`,
    kind: "structured",
    host: target.host,
    port: target.port,
    user: target.user,
    authMode,
    identityFile,
    knownHostsFile: target.knownHostsFile,
  };
  try {
    validateTargetDescriptor(descriptor);
  } catch {
    if (issues.length === 0) issues.push("combined target descriptor");
  }
  return issues;
}

function assertExternalDescriptor(target: ExternalV2Target): void {
  const issues = externalDescriptorIssues(target);
  if (issues.length > 0) {
    throw new Error(
      `BIGBUD_TEST_C06_EXTERNAL_TARGET has invalid descriptor fields: ${issues.join(", ")}.`,
    );
  }
}

async function unlockCredentialIfRequired(target: SshOwnerClientBoundTarget): Promise<void> {
  const state = await target.inspectCredential();
  if (state.unlocked || state.credential === "none") {
    a8TestPassphrase = undefined;
    a8TestPassword = undefined;
    return;
  }
  const credential = state.credential;
  const isPassword = credential === "password";
  if (!isPassword && credential !== "keyPassphrase") {
    a8TestPassphrase = undefined;
    a8TestPassword = undefined;
    throw new Error("A8-2 target needs an unsupported SSH credential.");
  }
  let secretText = isPassword ? a8TestPassword : a8TestPassphrase;
  a8TestPassword = undefined;
  a8TestPassphrase = undefined;
  if (!secretText) {
    const variable = isPassword ? "BIGBUD_TEST_C06_PASSWORD" : "BIGBUD_TEST_C06_PASSPHRASE";
    throw new Error(`A8-2 target requires a credential; set ${variable} for this run.`);
  }
  const secret = Buffer.from(secretText, "utf8");
  secretText = "";
  const unlocked = await unlockProductionCredential(
    target,
    isPassword ? "password" : "keyPassphrase",
    secret,
  );
  if (!unlocked.unlocked) {
    throw new Error(
      isPassword ? "A8-2 SSH password was not accepted." : "A8-2 key passphrase was not accepted.",
    );
  }
}

describe("A8-2 target descriptor preflight", () => {
  const validTarget: ExternalV2Target = {
    host: "example.com",
    port: 22,
    user: "test-user",
    identityFile: "/tmp/id_ed25519",
    knownHostsFile: "/tmp/known_hosts",
    cwd: "/tmp",
    remoteBinary: "/usr/local/bin/bigbud-remote-agent",
  };

  it("accepts a valid key-auth descriptor", () => {
    expect(externalDescriptorIssues(validTarget)).toEqual([]);
  });

  it("accepts password auth without an identity-file path", () => {
    expect(
      externalDescriptorIssues({ ...validTarget, authMode: "password", identityFile: "" }),
    ).toEqual([]);
  });

  it("names a non-literal identity path without printing its value", () => {
    expect(
      externalDescriptorIssues({ ...validTarget, identityFile: "~/.ssh/id_ed25519" }),
    ).toContain("identityFile");
  });

  it("reports identical identity and known-hosts paths", () => {
    expect(
      externalDescriptorIssues({ ...validTarget, knownHostsFile: validTarget.identityFile }),
    ).toContain("identityFile and knownHostsFile must differ");
  });
});

it.skipIf(external === undefined)(
  "creates and patches an empty file through the production SSH owner",
  { timeout: 240_000 },
  async () => {
    assertExternalDescriptor(external!);
    await withProductionV2Owner(external!, 1, async ({ handle, targets }) => {
      const { descriptor, cwd } = targets[0]!;
      const target = handle.target(descriptor, { signal: undefined });
      await a8Step("credential unlock", () => unlockCredentialIfRequired(target));
      const trust = await a8Step("host-trust inspection", () => target.inspectTrust());
      if (trust.state === "approvalRequired") {
        await a8Step("host-trust approval", () => target.approveTrust(trust.challenge));
      }
      const input = { executionTargetId: target.targetId, workspaceRoot: cwd };
      const relativePath = `a8-2-${randomUUID()}.txt`;
      const bytes = Buffer.from("created empty, then patched\n");
      const created = await a8Step("remote empty-file create", () =>
        target.createSshOwnerWorkspaceFile({
          ...input,
          relativePath,
          contents: new Uint8Array(),
        }),
      );
      expect(created).toBe("created");

      const begun = await a8Step("patch begin", () =>
        target.workspacePatch({
          ...input,
          relativePath,
          step: "begin",
          binding: {
            baseSha256: sha256(new Uint8Array()),
            baseSize: 0,
            resultSha256: sha256(bytes),
            resultSize: bytes.byteLength,
            edits: [{ offset: 0, deleteLength: 0, insertLength: bytes.byteLength }],
          },
        }),
      );
      expect(begun.refusal).toBe("none");
      const uploadId = begun.uploadId;
      const part = await a8Step("patch part", () =>
        target.workspacePatch({
          ...input,
          relativePath,
          step: "part",
          uploadId,
          offset: 0,
          data: bytes,
        }),
      );
      expect(part.refusal).toBe("none");
      let compose = await a8Step("patch compose", () =>
        target.workspacePatch({
          ...input,
          relativePath,
          step: "compose",
          uploadId,
        }),
      );
      expect(compose.refusal).toBe("none");
      while (compose.state === 2) {
        compose = await a8Step("patch compose", () =>
          target.workspacePatch({
            ...input,
            relativePath,
            step: "compose",
            uploadId,
          }),
        );
        expect(compose.refusal).toBe("none");
      }
      expect(compose.state).toBe(3);
      const committed = await a8Step("patch commit", () =>
        target.workspacePatch({
          ...input,
          relativePath,
          step: "commit",
          uploadId,
        }),
      );
      expect(committed).toMatchObject({
        refusal: "none",
        state: 4,
        resultSha256: sha256(bytes).toString("hex"),
      });

      const read = await a8Step("patch result read-back", () =>
        target.readSshOwnerWorkspaceFile({
          ...input,
          relativePath,
          kind: "range",
          offset: 0,
          maxBytes: bytes.byteLength,
        }),
      );
      expect(Buffer.from(read.data)).toEqual(bytes);
      expect(sha256(read.data).toString("hex")).toBe(sha256(bytes).toString("hex"));
    });
  },
);
