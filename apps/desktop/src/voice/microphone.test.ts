import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestMicrophoneAccess } from "./microphone";

const mocks = vi.hoisted(() => ({
  getMediaAccessStatus: vi.fn(),
  askForMediaAccess: vi.fn(),
  openExternal: vi.fn(),
}));
vi.mock("electron", () => ({ systemPreferences: mocks, shell: mocks }));

it.runIf(process.platform === "win32")(
  "opens Windows microphone privacy settings when denied",
  async () => {
    mocks.getMediaAccessStatus.mockReturnValue("denied");
    await requestMicrophoneAccess();
    expect(mocks.openExternal).toHaveBeenCalledWith("ms-settings:privacy-microphone");
    expect(mocks.askForMediaAccess).not.toHaveBeenCalled();
  },
);

describe.runIf(process.platform === "darwin")("macOS microphone permission", () => {
  beforeEach(() => vi.clearAllMocks());
  it("requests first-time consent without opening Settings", async () => {
    mocks.getMediaAccessStatus.mockReturnValue("not-determined");
    mocks.askForMediaAccess.mockResolvedValue(false);
    await requestMicrophoneAccess();
    expect(mocks.askForMediaAccess).toHaveBeenCalledWith("microphone");
    expect(mocks.openExternal).not.toHaveBeenCalled();
  });
  it("opens the microphone pane instead of repeating a denied request", async () => {
    mocks.getMediaAccessStatus.mockReturnValue("denied");
    await requestMicrophoneAccess();
    expect(mocks.askForMediaAccess).not.toHaveBeenCalled();
    expect(mocks.openExternal).toHaveBeenCalledWith(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    );
  });
  it.each(["granted", "restricted"])("does not request access when %s", async (status) => {
    mocks.getMediaAccessStatus.mockReturnValue(status);
    await requestMicrophoneAccess();
    expect(mocks.askForMediaAccess).not.toHaveBeenCalled();
    expect(mocks.openExternal).not.toHaveBeenCalled();
  });
});
