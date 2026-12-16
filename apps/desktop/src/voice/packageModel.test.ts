import { describe, expect, it } from "vitest";
import { isPackageModel, packagePartial, packagePartials, type PackageModel } from "./packageModel";

const digest = "a".repeat(64);
const componentDigest = "b".repeat(64);
const model: PackageModel = {
  id: "voice-pack",
  name: "Voice pack",
  bytes: 4,
  minFreeRam: 1,
  languages: ["en"],
  live: true,
  previewMode: "streaming",
  regional: false,
  installed: false,
  external: false,
  license: "MIT",
  repository: "example/voice-pack",
  sha256: digest,
  revision: "c".repeat(40),
  directory: "model-files",
  files: [
    { role: "encoder", filename: "encoder.onnx", bytes: 1, sha256: componentDigest },
    { role: "decoder", filename: "decoder.onnx", bytes: 1, sha256: componentDigest },
    { role: "joiner", filename: "joiner.onnx", bytes: 1, sha256: componentDigest },
    { role: "tokens", filename: "tokens.txt", bytes: 1, sha256: componentDigest },
  ],
};

describe("voice package models", () => {
  it("accepts only pinned package digests and well-formed package components", () => {
    expect(isPackageModel(model, [digest])).toBe(true);
    expect(isPackageModel(model, [])).toBe(false);
    expect(isPackageModel({ ...model, files: model.files.slice(1) }, [digest])).toBe(false);
    expect(
      isPackageModel(
        {
          ...model,
          files: [{ ...model.files[0]!, filename: "../encoder.onnx" }, ...model.files.slice(1)],
        },
        [digest],
      ),
    ).toBe(false);
    expect(isPackageModel({ ...model, bytes: 5 }, [digest])).toBe(false);
    expect(isPackageModel({ ...model, id: "speech-detector" }, [digest])).toBe(false);
  });

  it("uses digest-scoped partial filenames for every component", () => {
    const root = "/tmp/job";
    expect(packagePartial(root, model, "encoder")).toBe(
      `${root}/voice-pack.${digest}.encoder.partial`,
    );
    expect(packagePartials(root, model)).toEqual([
      `${root}/voice-pack.${digest}.encoder.partial`,
      `${root}/voice-pack.${digest}.decoder.partial`,
      `${root}/voice-pack.${digest}.joiner.partial`,
      `${root}/voice-pack.${digest}.tokens.partial`,
    ]);
    expect(() => packagePartial(root, model, "invalid" as never)).toThrow(
      "Invalid package component",
    );
  });
});
