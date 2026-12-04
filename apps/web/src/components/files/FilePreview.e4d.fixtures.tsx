import { vi, type Mock } from "vitest";

/** E4d preview harness: reads (whole or in parts), stat polls and saves are all mocks. */
const mocks: {
  read: Mock;
  part: Mock;
  stat: Mock;
  write: Mock;
  upload: Mock;
  progress: Mock;
  contextMenu: Mock;
} = vi.hoisted(() => ({
  read: vi.fn(),
  part: vi.fn(),
  stat: vi.fn(),
  write: vi.fn(),
  upload: vi.fn(),
  progress: vi.fn(),
  contextMenu: vi.fn(),
}));
export { mocks };

const projects = () => ({
  readFilePreview: mocks.read,
  readFilePreviewPart: mocks.part,
  statFile: mocks.stat,
  writeFile: mocks.write,
  writeFileUpload: mocks.upload,
  writeFileProgress: mocks.progress,
  onDirectoryChange: () => () => {},
});
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({ projects: projects() }),
  ensureNativeApi: () => ({ projects: projects(), contextMenu: { show: mocks.contextMenu } }),
}));
vi.mock("../../rpc/serverState", () => ({ useServerConfig: () => ({}) }));
vi.mock("../../hooks/useTheme", () => ({ useTheme: () => ({ resolvedTheme: "light" }) }));

import { FilePreview } from "./FilePreview";
import { TooltipProvider } from "../ui/tooltip";

export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const AGENT = "ssh:host=dev&transport=agent";
export const DIRECT_SSH = "ssh:host=dev&transport=direct-ssh";

export function e4dPreview(relativePath: string, executionTargetId?: string, height = 320) {
  return (
    <TooltipProvider>
      <div style={{ width: 640, height }}>
        <FilePreview
          cwd="/workspace"
          relativePath={relativePath}
          executionTargetId={executionTargetId}
          canNavigateBack={false}
          canNavigateForward={false}
          onNavigateBack={() => {}}
          onNavigateForward={() => {}}
        />
      </div>
    </TooltipProvider>
  );
}

export function resetE4dMocks() {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.stat.mockResolvedValue({ unsupported: true });
  mocks.progress.mockResolvedValue({ phase: "idle", doneBytes: 0, totalBytes: 0 });
}
