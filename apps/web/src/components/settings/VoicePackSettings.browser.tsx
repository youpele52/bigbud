import "../../index.css";

import type { ReadbackState, VoiceState } from "@bigbud/contracts/voice";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { VoicePackSettings } from "./VoicePackSettings";

const command = vi.fn(async (_command: unknown) => undefined);

function state(overrides: Partial<ReadbackState> = {}): VoiceState {
  const readback: ReadbackState = {
    enabled: true,
    acknowledged: true,
    mode: "full",
    voice: null,
    rate: 1,
    includeCode: false,
    includePaths: false,
    includeUrls: false,
    voices: [],
    status: "idle",
    packs: [
      {
        id: "kokoro",
        name: "Kokoro",
        bytes: 10485760,
        installed: false,
        recommended: true,
        speakers: 5,
        license: "Apache-2.0",
      },
      {
        id: "kitten",
        name: "Kitten",
        bytes: 2097152,
        installed: true,
        recommended: false,
        speakers: 2,
        license: "MIT",
      },
    ],
    ...overrides,
  };
  return { readback, settingsReadOnly: false } as VoiceState;
}

describe("VoicePackSettings", () => {
  beforeEach(() => {
    command.mockClear();
    window.desktopBridge = { voice: { command } } as never;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete window.desktopBridge;
  });

  it("keeps recovery visible after a failed storage check without offering downloads", async () => {
    const view = await render(
      <VoicePackSettings state={state({ packs: [], packError: "Storage unavailable" })} />,
    );
    expect(view.getByRole("alert")).toHaveTextContent("Storage unavailable");
    await view.getByRole("button", { name: "Recheck voice packs" }).click();
    expect(command).toHaveBeenCalledExactlyOnceWith({ type: "readback-pack-refresh" });
  });
  it("lets users rediscover a repaired external folder after a successful scan", async () => {
    const view = await render(<VoicePackSettings state={state()} />);
    await view.getByRole("button", { name: "Recheck voice packs" }).click();
    expect(command).toHaveBeenCalledExactlyOnceWith({ type: "readback-pack-refresh" });
  });
  it("hides the row when no packs are offered", async () => {
    const view = await render(<VoicePackSettings state={null} />);
    await view.rerender(<VoicePackSettings state={state({ packs: [] })} />);
    await expect.element(view.getByText("Text to speech models")).not.toBeInTheDocument();
    expect(command).not.toHaveBeenCalled();
  });

  it("explains when this platform has no text to speech runtime", async () => {
    const view = await render(<VoicePackSettings state={state({ packsUnsupported: true })} />);
    await expect
      .element(view.getByRole("heading", { name: "Text to speech models" }))
      .toBeVisible();
    await expect.element(view.getByText(/aren’t available on this platform/)).toBeVisible();
  });

  it("counts downloads and system voices like the speech to text models", async () => {
    const voices = [
      { id: "system:a", name: "A", language: "en-US" },
      { id: "neural:kokoro:0", name: "Kokoro 0", language: "en-US" },
    ];
    const view = await render(<VoicePackSettings state={state({ voices })} />);
    await expect
      .element(view.getByText(/text to speech model downloads plus 1 system voice managed/))
      .toBeVisible();
    await expect
      .element(view.getByRole("region", { name: "Recommended text to speech model" }))
      .toBeVisible();
    const more = [...voices, { id: "system:b", name: "B", language: "en-GB" }];
    await view.rerender(<VoicePackSettings state={state({ voices: more })} />);
    await expect.element(view.getByText(/plus 2 system voices managed/)).toBeVisible();
  });

  it("offers both recommendations and lets users try the other Kitten models", async () => {
    const [kokoro, kitten] = state().readback!.packs!;
    const packs = [
      kokoro!,
      { ...kitten!, recommended: true },
      { ...kitten!, id: "kitten-micro" as const, name: "Kitten Micro", installed: false },
      { ...kitten!, id: "kitten-mini" as const, name: "Kitten Mini" },
    ];
    const view = await render(<VoicePackSettings state={state({ packs })} />);
    await view.getByText("Browse all 4 text to speech models").click();
    expect(view.getByText("Recommended").all()).toHaveLength(2);
    await view.getByRole("button", { name: "Download Kitten Micro" }).click();
    expect(command).toHaveBeenLastCalledWith({
      type: "readback-pack-install",
      pack: "kitten-micro",
    });
    await view.rerender(
      <VoicePackSettings
        state={state({ packs, packDownload: { id: "kitten-micro", received: 1, total: 2 } })}
      />,
    );
    await expect
      .element(view.getByRole("button", { name: "Cancel Kitten Micro download" }))
      .toBeVisible();
    await view.rerender(
      <VoicePackSettings
        state={state({
          packs: [packs[0]!, packs[1]!, { ...packs[2]!, installed: true }, packs[3]!],
        })}
      />,
    );
    await expect.element(view.getByRole("button", { name: "Select Kitten Micro" })).toBeVisible();
    await view.getByRole("button", { name: "Select Kitten Mini" }).click();
    expect(command).toHaveBeenLastCalledWith({
      type: "readback-configure",
      preferences: { voice: "neural:kitten-mini:0" },
    });
  });
  it("shows download size and local storage details without starting a download", async () => {
    const view = await render(<VoicePackSettings state={state()} />);
    await expect
      .element(
        view.getByText(
          /English voices locally.*app storage.*shared runtime.*Voice & playback below/,
        ),
      )
      .toBeVisible();
    await expect
      .element(view.getByText("Recommended"))
      .toHaveClass("rounded-full", "bg-blue-500/10");
    await expect.element(view.getByText("10.00 MiB · 5 speakers · en")).toBeVisible();
    expect(command).not.toHaveBeenCalled();
    await view.getByRole("button", { name: "Download Kokoro" }).click();
    expect(command).toHaveBeenCalledExactlyOnceWith({
      type: "readback-pack-install",
      pack: "kokoro",
    });
  });

  it("credits Pocket TTS and links to its terms, but not for other packs", async () => {
    const [kokoro] = state().readback!.packs!;
    const view = await render(<VoicePackSettings state={state({ packs: [kokoro!] })} />);
    const terms = view.getByRole("link", { name: "Kyutai’s terms of use" });
    await expect.element(terms).not.toBeInTheDocument();
    const pocket = {
      ...kokoro!,
      id: "pocket" as const,
      name: "Pocket TTS",
      license: "CC BY 4.0 model",
      credit: "Pocket TTS by Kyutai.",
    };
    await view.rerender(<VoicePackSettings state={state({ packs: [pocket] })} />);
    await expect.element(view.getByText("License: CC BY 4.0 model")).toBeVisible();
    await expect.element(view.getByText("Pocket TTS by Kyutai.")).toBeVisible();
    await expect
      .element(terms)
      .toHaveAttribute("href", "https://github.com/kyutai-labs/pocket-tts");
    await expect
      .element(view.getByRole("link", { name: "Model source" }))
      .toHaveAttribute(
        "href",
        "https://huggingface.co/csukuangfj2/sherpa-onnx-pocket-tts-int8-2026-01-26",
      );
  });

  it("shows progress, prevents conflicting actions and cancels only the active pack", async () => {
    const view = await render(
      <VoicePackSettings
        state={state({ packDownload: { id: "kokoro", received: 1024, total: 2048 } })}
      />,
    );
    await expect
      .element(view.getByRole("progressbar", { name: "Downloading Kokoro" }))
      .toHaveAttribute("aria-valuenow", "50");
    await expect.element(view.getByText("1.00 KiB of 2.00 KiB")).toBeVisible();
    await view.getByText("Browse all 2 text to speech models").click();
    await expect.element(view.getByRole("button", { name: "Delete Kitten" })).toBeDisabled();
    await view.getByRole("button", { name: "Cancel Kokoro download" }).click();
    expect(command).toHaveBeenCalledExactlyOnceWith({
      type: "readback-pack-cancel",
      pack: "kokoro",
    });
  });

  it("uses speaker zero and preserves a speaker already selected above", async () => {
    const view = await render(<VoicePackSettings state={state()} />);
    await view.getByText("Browse all 2 text to speech models").click();
    await view.getByRole("button", { name: "Select Kitten" }).click();
    expect(command).toHaveBeenCalledExactlyOnceWith({
      type: "readback-configure",
      preferences: { voice: "neural:kitten:0" },
    });
    await view.rerender(<VoicePackSettings state={state({ voice: "neural:kitten:1" })} />);
    await expect.element(view.getByText(/In use/)).toBeVisible();
    await expect.element(view.getByRole("button", { name: "Delete Kitten" })).toBeEnabled();
    expect(command).toHaveBeenCalledTimes(1);
    await view.getByRole("button", { name: "Deselect Kitten" }).click();
    expect(command).toHaveBeenLastCalledWith({
      type: "readback-configure",
      preferences: { voice: null },
    });
    await view.rerender(<VoicePackSettings state={state()} />);
    await view.getByRole("button", { name: "Select Kitten" }).click();
    expect(command).toHaveBeenLastCalledWith({
      type: "readback-configure",
      preferences: { voice: "neural:kitten:0" },
    });
  });

  it("confirms deleting installed packs", async () => {
    vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const view = await render(<VoicePackSettings state={state()} />);
    await view.getByText("Browse all 2 text to speech models").click();
    const remove = view.getByRole("button", { name: "Delete Kitten" });
    await remove.click();
    expect(command).not.toHaveBeenCalled();
    await remove.click();
    expect(command).toHaveBeenCalledExactlyOnceWith({
      type: "readback-pack-remove",
      pack: "kitten",
    });
  });

  it("switches to the system voice before deleting the pack in use", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const view = await render(<VoicePackSettings state={state({ voice: "neural:kitten:1" })} />);
    const remove = view.getByRole("button", { name: "Delete Kitten" });
    await remove.click();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("in use now"));
    await expect
      .poll(() => command.mock.calls.map(([sent]) => sent))
      .toEqual([
        { type: "readback-configure", preferences: { voice: null } },
        { type: "readback-pack-remove", pack: "kitten" },
      ]);

    command.mockClear();
    command.mockRejectedValueOnce(new Error("Voice settings changed. Retry."));
    await remove.click();
    await expect.poll(() => command.mock.calls.length).toBe(1);
    expect(command).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "readback-pack-remove" }),
    );
  });

  it("never offers a damaged pack for download or selection", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const packs = [{ ...state().readback!.packs![0]!, damaged: true, partial: true }];
    const view = await render(
      <VoicePackSettings state={state({ packs, voice: "neural:kokoro:3" })} />,
    );
    await expect.element(view.getByText(/Damaged pack/)).toBeVisible();
    await expect.element(view.getByRole("button", { name: "Deselect Kokoro" })).toBeVisible();
    await expect.element(view.getByRole("button", { name: "Delete Kokoro" })).toBeEnabled();
    await expect
      .element(view.getByRole("button", { name: /^(Download|Select) Kokoro/ }))
      .not.toBeInTheDocument();
    await view.rerender(<VoicePackSettings state={state({ packs })} />);
    await expect
      .element(view.getByRole("button", { name: "Download Kokoro" }))
      .not.toBeInTheDocument();
    await view.getByRole("button", { name: "Delete Kokoro" }).click();
    expect(command).toHaveBeenCalledExactlyOnceWith({
      type: "readback-pack-remove",
      pack: "kokoro",
    });
  });

  it("allows resuming or deleting a cancelled download", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const packs = [{ ...state().readback!.packs![0]!, partial: true }];
    const view = await render(
      <VoicePackSettings state={state({ packs, voice: "neural:kokoro:1" })} />,
    );
    await expect.element(view.getByText(/Incomplete download/)).toBeVisible();
    await expect.element(view.getByRole("button", { name: "Delete Kokoro" })).toBeEnabled();
    await view.rerender(<VoicePackSettings state={state({ packs })} />);
    await view.getByRole("button", { name: "Download Kokoro" }).click();
    expect(command).toHaveBeenCalledExactlyOnceWith({
      type: "readback-pack-install",
      pack: "kokoro",
    });
    await view.rerender(
      <VoicePackSettings
        state={state({ packs, packDownload: { id: "kokoro", received: 1, total: 2 } })}
      />,
    );
    await expect
      .element(view.getByRole("button", { name: "Delete Kokoro" }))
      .not.toBeInTheDocument();
    await view.getByRole("button", { name: "Cancel Kokoro download" }).click();
    await view.rerender(<VoicePackSettings state={state({ packs })} />);
    await view.getByRole("button", { name: "Delete Kokoro" }).click();
    expect(command).toHaveBeenLastCalledWith({ type: "readback-pack-remove", pack: "kokoro" });
  });

  it("announces errors and disables changes in read-only settings", async () => {
    const view = await render(
      <VoicePackSettings
        state={{ ...state({ packError: "Not enough space" }), settingsReadOnly: true }}
      />,
    );
    await expect.element(view.getByRole("alert")).toHaveTextContent("Not enough space");
    await view.getByText("Browse all 2 text to speech models").click();
    for (const name of ["Download Kokoro", "Select Kitten", "Delete Kitten"]) {
      await expect.element(view.getByRole("button", { name })).toBeDisabled();
    }
    expect(command).not.toHaveBeenCalled();
  });

  it("offers runtime-only repair and confirms cleanup without targeting external models", async () => {
    const packs = [{ ...state().readback!.packs![0]!, runtimeOnly: true, external: true }];
    const view = await render(
      <VoicePackSettings state={state({ packs, runtimeRemovable: true })} />,
    );
    await expect
      .element(view.getByRole("button", { name: "Delete Kokoro" }))
      .not.toBeInTheDocument();
    await view.getByRole("button", { name: "Download runtime for Kokoro" }).click();
    expect(command).toHaveBeenCalledExactlyOnceWith({
      type: "readback-pack-install",
      pack: "kokoro",
    });
    vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const clear = view.getByRole("button", { name: "Remove unused runtime files" });
    await clear.click();
    expect(command).toHaveBeenCalledOnce();
    await clear.click();
    expect(command).toHaveBeenLastCalledWith({ type: "readback-pack-clear-runtime" });
  });
});
