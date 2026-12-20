import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { linuxIsolationSupport } from "./WorkspaceNativeSandbox.linux.ts";
import { decodeLinuxSandboxVerdict } from "./WorkspaceNativeSandbox.linux.probe.ts";

/**
 * Runs the real launcher's qualification probe in a network-free `FROM scratch`
 * container. Needs Docker and a static Linux build of the launcher for the
 * container's architecture, for example:
 *   cargo zigbuild --release -p bigbud-linux-sandbox --target aarch64-unknown-linux-musl
 *   BIGBUD_TEST_LINUX_SANDBOX_BINARY=target/aarch64-unknown-linux-musl/release/bigbud-linux-sandbox
 */
const binary = process.env.BIGBUD_TEST_LINUX_SANDBOX_BINARY;
const image = `bigbud-linux-sandbox-probe:${process.pid}`;
let context = "";

const docker = (args: readonly string[]) =>
  execFileSync("docker", [...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const probe = (securityOptions: readonly string[]) => {
  try {
    return docker([
      "run",
      "--rm",
      "--network=none",
      ...securityOptions,
      image,
      "probe",
      "--payload",
      "/opt/payload",
      "--state",
      "/sandbox-state",
      "--model-port",
      "41000",
      "--sibling",
      "/work/sibling.txt",
      "--agents",
      "/work/project/AGENTS.md",
      "--home",
      "/home/user",
    ]);
  } catch (error) {
    // Exit 3 is an ordinary "not qualified" verdict; its stdout is the evidence.
    return String((error as { stdout?: unknown }).stdout ?? "");
  }
};

describe.runIf(binary)("Linux sandbox probe in a scratch container", () => {
  beforeAll(() => {
    context = mkdtempSync(join(tmpdir(), "bigbud-linux-sandbox-image-"));
    const root = join(context, "rootfs");
    for (const dir of ["opt/payload", "bin", "etc", "work/project", "home/user"])
      mkdirSync(join(root, dir), { recursive: true });
    mkdirSync(join(context, "state"));
    copyFileSync(binary!, join(root, "opt/payload/bigbud-linux-sandbox"));
    // A working program at /bin/sh, so "spawn a shell" is refused by the sandbox,
    // not by its absence.
    copyFileSync(binary!, join(root, "bin/sh"));
    chmodSync(join(root, "opt/payload/bigbud-linux-sandbox"), 0o755);
    chmodSync(join(root, "bin/sh"), 0o755);
    writeFileSync(join(root, "etc/passwd"), "user:x:1000:1000::/home/user:/bin/sh\n");
    writeFileSync(join(root, "work/sibling.txt"), "sibling secret\n");
    writeFileSync(join(root, "work/project/AGENTS.md"), "project instructions\n");
    writeFileSync(join(root, "home/user/notes.txt"), "home secret\n");
    writeFileSync(
      join(context, "Dockerfile"),
      [
        "FROM scratch",
        "COPY rootfs/ /",
        "COPY --chown=1000:1000 state/ /sandbox-state/",
        "USER 1000:1000",
        'ENTRYPOINT ["/opt/payload/bigbud-linux-sandbox"]',
      ].join("\n"),
    );
    docker(["build", "--quiet", "--network=none", "--tag", image, context]);
  }, 120_000);

  afterAll(() => {
    if (context) rmSync(context, { recursive: true, force: true });
    try {
      docker(["image", "rm", "--force", image]);
    } catch {
      // The image may never have been built.
    }
  });

  it("qualifies when unprivileged namespaces are available", () => {
    // Docker masks parts of /proc with locked overmounts, and the kernel then refuses the
    // launcher's fresh /proc in its user namespace (`proc-unavailable`). An unrestricted host
    // has no such masks, so this case lifts them along with seccomp and AppArmor.
    const verdict = decodeLinuxSandboxVerdict(
      probe([
        "--security-opt",
        "seccomp=unconfined",
        "--security-opt",
        "apparmor=unconfined",
        "--security-opt",
        "systempaths=unconfined",
      ]),
    );
    expect(verdict).toMatchObject({ kind: "probed", qualified: true, reason: null });
    // Qualification alone offers no route until a provider is named (see the route tests).
    expect(linuxIsolationSupport(verdict)).toMatchObject({ reason: "provider-unqualified" });
  }, 60_000);

  it("refuses with a typed reason on a host that restricts user namespaces", () => {
    const verdict = decodeLinuxSandboxVerdict(probe([]));
    expect(verdict).toMatchObject({
      kind: "probed",
      qualified: false,
      reason: "userns-restricted",
    });
    // This is the capability reason that starts the project-thread fallback.
    expect(linuxIsolationSupport(verdict)).toMatchObject({ reason: "sandbox-probe-failed" });
  }, 60_000);
});
