import { describe, expect, it } from "vitest";
import { createNativeDropCapture } from "./dropCapture.preload";

const event = (isTrusted: boolean, files: readonly unknown[] = ["native-file"]) => ({
  isTrusted,
  dataTransfer: { files },
});

describe("isolated preload native drop capture", () => {
  it("cannot issue a path list before a trusted OS drop", () => {
    const capture = createNativeDropCapture(() => "/drop/file");
    expect(capture.consume()).toBeNull();
  });

  it("ignores synthetic drops and does not replace the trusted capture", () => {
    const capture = createNativeDropCapture(() => "/drop/trusted");
    capture.capture(event(false));
    expect(capture.consume()).toBeNull();
    capture.capture(event(true));
    capture.capture(event(false));
    expect(capture.consume()).toEqual(["/drop/trusted"]);
  });

  it("consumes a trusted captured drop exactly once", () => {
    const capture = createNativeDropCapture((file) => `/drop/${String(file)}`);
    capture.capture(event(true, ["a", "b"]));
    expect(capture.consume()).toEqual(["/drop/a", "/drop/b"]);
    expect(capture.consume()).toBeNull();
  });
});
