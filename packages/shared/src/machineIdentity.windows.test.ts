import { describe, expect, it } from "vitest";

import { machineIdentityFromPlatformId } from "./machineIdentity";
import { normalizeWindowsMachineGuid, parseRegMachineGuid } from "./machineIdentity.windows";
import { windowsSystemRoot } from "./windowsSystemTool";

const GUID = "1B2C3D4E-5F60-4718-9A0B-C1D2E3F40516";
const REG_OUTPUT = [
  "",
  "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography",
  `    MachineGuid    REG_SZ    ${GUID}`,
  "",
  "",
].join("\r\n");

describe("parseRegMachineGuid", () => {
  it("reads and lower-cases the MachineGuid value from reg query output", () => {
    expect(parseRegMachineGuid(REG_OUTPUT)).toBe(GUID.toLowerCase());
    expect(parseRegMachineGuid(REG_OUTPUT.replaceAll("\r\n", "\n"))).toBe(GUID.toLowerCase());
  });

  it("refuses output without a valid REG_SZ GUID", () => {
    for (const output of [
      "",
      "ERROR: The system was unable to find the specified registry key or value.",
      REG_OUTPUT.replace("REG_SZ", "REG_EXPAND_SZ"),
      REG_OUTPUT.replace("MachineGuid", "OtherValue"),
      REG_OUTPUT.replace(GUID, "not-a-guid"),
      REG_OUTPUT.replace(GUID, `${GUID} trailing`),
      REG_OUTPUT.replace(GUID, "00000000-0000-0000-0000-000000000000"),
      REG_OUTPUT.replace(GUID, `{${GUID}}`),
    ]) {
      expect(parseRegMachineGuid(output)).toBeUndefined();
    }
  });
});

describe("normalizeWindowsMachineGuid", () => {
  it("validates 8-4-4-4-12 hex like the Rust Windows owner", () => {
    expect(normalizeWindowsMachineGuid(GUID)).toBe(GUID.toLowerCase());
    expect(normalizeWindowsMachineGuid("1b2c3d4e5f6047189a0bc1d2e3f40516")).toBeUndefined();
    expect(normalizeWindowsMachineGuid(`${GUID}\0`)).toBeUndefined();
    expect(normalizeWindowsMachineGuid(` ${GUID}`)).toBeUndefined();
  });
});

describe("Windows machine identity digest", () => {
  it("matches the Rust remote agent's machine-v1 digest for the same MachineGuid", () => {
    // Computed independently: printf 'bigbud.machine-identity.v1\0%s' \
    //   1b2c3d4e-5f60-4718-9a0b-c1d2e3f40516 | shasum -a 256
    // The Rust owner lower-cases the registry text before `host_digest`, so an upper-case registry
    // value must give the same digest as its lower-case form, never the upper-case digest.
    const expected = "machine-v1:62f89c3ce053e17c60a53d2e540eb54388c68c62a8e92edb6eaeba25d82562fc";
    const raw = parseRegMachineGuid(REG_OUTPUT);
    expect(raw).toBeDefined();
    expect(machineIdentityFromPlatformId(raw!)).toBe(expected);
    expect(machineIdentityFromPlatformId(GUID)).not.toBe(expected);
  });
});

describe("windowsSystemRoot", () => {
  it("accepts a plain drive path and falls back otherwise", () => {
    expect(windowsSystemRoot("D:\\Windows\\")).toBe("D:\\Windows");
    expect(windowsSystemRoot(undefined)).toBe("C:\\Windows");
    expect(windowsSystemRoot("\\\\server\\share")).toBe("C:\\Windows");
    expect(windowsSystemRoot('C:\\Win"dows')).toBe("C:\\Windows");
    expect(windowsSystemRoot("%windir%")).toBe("C:\\Windows");
  });
});
