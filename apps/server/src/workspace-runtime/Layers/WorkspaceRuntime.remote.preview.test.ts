import { describe, expect, it } from "vitest";

import type { RemoteAgentReadFileRequest } from "../../remote-agent/remoteAgentProtocol.ts";
import type { RemoteAgentWorkspaceClient } from "../../remote-agent/remoteAgentWorkspaceClient.ts";
import {
  FULL_READ_TEXT_DELIVERY_MAX_BYTES,
  REMOTE_AGENT_FULL_READ_MAX_BYTES,
} from "../../workspace/WorkspaceFileFullRead.ts";
import { fullReadAgent, preview, sha } from "./WorkspaceRuntime.remote.preview.fixtures.ts";
import { REMOTE_AGENT_FULL_READ_PART_BYTES } from "./WorkspaceRuntime.remote.preview.ts";

// "こんにちは" in Shift_JIS.
const SHIFT_JIS = Uint8Array.of(0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd);

describe("remote agent full read (E4b)", () => {
  it("reads past the old 5 MiB preview in leased parts and keeps UTF-8 editable", async () => {
    const bytes = new Uint8Array(6 * 1024 * 1024 + 3).fill(0x61);
    bytes.set(new TextEncoder().encode("\r\n"), 10);
    const { client, requests } = fullReadAgent({ bytes });
    const read = await preview(client);
    expect(read.contents.length).toBe(bytes.byteLength);
    expect(read).toMatchObject({
      sizeBytes: bytes.byteLength,
      truncated: false,
      sha256: sha(bytes),
      edit: { mode: "guarded" },
      textFormat: { encoding: "utf-8", bom: false, lineEnding: "crlf" },
    });
    expect(requests.map((request) => request.offset)).toEqual(
      Array.from(
        { length: Math.ceil(bytes.byteLength / REMOTE_AGENT_FULL_READ_PART_BYTES) },
        (_, index) => index * REMOTE_AGENT_FULL_READ_PART_BYTES,
      ),
    );
    expect(new Set(requests.map((request) => request.readLease)).size).toBe(1);
  });

  it("restarts with a fresh lease when the agent says the file changed", async () => {
    const bytes = new Uint8Array(REMOTE_AGENT_FULL_READ_PART_BYTES + 5).fill(0x62);
    const { client, requests } = fullReadAgent({ bytes }, { refuseOnce: "FILE_CHANGED" });
    await expect(preview(client)).resolves.toMatchObject({ truncated: false });
    const leases = [...new Set(requests.map((request) => request.readLease))];
    expect(leases).toHaveLength(2);
    expect(requests.at(-2)).toEqual({ offset: 0, readLease: leases[1] });
  });

  it("decodes Shift_JIS and reports it read only until saves re-encode (E4c)", async () => {
    const { client } = fullReadAgent({ bytes: SHIFT_JIS });
    await expect(preview(client, "jp.txt")).resolves.toMatchObject({
      contents: "こんにちは",
      sha256: sha(SHIFT_JIS),
      truncated: false,
      edit: { mode: "readOnly", reason: "encodingNotSaveable" },
      textFormat: { encoding: "shift_jis", bom: false, lineEnding: "none" },
    });
  });

  it("stops after the first part of a binary file or a file over the 1 GiB cap", async () => {
    const binary = fullReadAgent({ bytes: Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10) });
    await expect(preview(binary.client, "image.dat")).resolves.toEqual({
      relativePath: "image.dat",
      contents: "",
      sizeBytes: 8,
      truncated: true,
      edit: { mode: "readOnly", maxBytes: 0, reason: "binary" },
    });
    const huge = fullReadAgent({
      bytes: new TextEncoder().encode("first line\nsecond"),
      totalBytes: REMOTE_AGENT_FULL_READ_MAX_BYTES + 1,
    });
    await expect(preview(huge.client)).resolves.toMatchObject({
      contents: "first line\nsecond",
      truncated: true,
      edit: { mode: "readOnly", reason: "tooLarge", limitBytes: FULL_READ_TEXT_DELIVERY_MAX_BYTES },
    });
    expect(huge.requests).toHaveLength(1);
    // Stopped early: both leases are dropped now, not after they idle out.
    expect(binary.released).toHaveLength(1);
    expect(huge.released).toEqual([huge.requests[0]?.readLease]);
  });

  it("keeps an older agent's single 5 MiB preview, now decoded", async () => {
    const legacy = {
      connection: { supportsCapability: (name: string) => name === "workspace.write" },
      openWorkspace: async () => ({ accepted: true, errorCode: "", errorMessage: "" }),
      readFile: async ({ readLease }: RemoteAgentReadFileRequest) => {
        expect(readLease).toBeUndefined();
        return {
          terminal: true,
          bytes: SHIFT_JIS,
          totalBytes: SHIFT_JIS.byteLength,
          truncated: false,
          errorCode: "",
          errorMessage: "",
        };
      },
    } as unknown as RemoteAgentWorkspaceClient;
    await expect(preview(legacy, "jp.txt")).resolves.toMatchObject({
      contents: "こんにちは",
      edit: { reason: "encodingNotSaveable" },
    });
  });
});
