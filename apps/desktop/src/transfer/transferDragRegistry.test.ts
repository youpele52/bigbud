import { afterEach, describe, expect, it } from "vitest";
import {
  clearPublishedDragCandidates,
  consumePublishedFile,
  registerDestinationFolder,
  registerPublishedFile,
  resolveDestinationFolder,
} from "./transferDragRegistry";

afterEach(clearPublishedDragCandidates);

describe("published transfer drag IDs", () => {
  it("resolves destination grants and consumes exact registered paths once", () => {
    const destinationGrantId = registerDestinationFolder("/downloads/job", 1_000);
    expect(resolveDestinationFolder(destinationGrantId, 1_001)).toEqual({
      root: "/downloads/job",
      issuedAt: 1_000,
    });
    const dragId = registerPublishedFile(
      "/downloads/job/result.txt",
      "/downloads/job",
      1_000,
      1_001,
    );
    expect(consumePublishedFile(dragId, 1_002)).toEqual({
      path: "/downloads/job/result.txt",
      root: "/downloads/job",
      destinationIssuedAt: 1_000,
    });
    expect(consumePublishedFile(dragId, 1_002)).toBeNull();
  });

  it("expires destination and drag registrations", () => {
    const destination = registerDestinationFolder("/downloads", 1_000);
    const dragId = registerPublishedFile("/downloads/file.txt", "/downloads", 1_000, 1_000);
    expect(resolveDestinationFolder(destination, 86_401_001)).toBeNull();
    expect(consumePublishedFile(dragId, 86_401_001)).toBeNull();
  });

  it("bounds retained registration counts", () => {
    const oldestDestination = registerDestinationFolder("/downloads/0", 1_000);
    const oldestDrag = registerPublishedFile("/downloads/0/file", "/downloads/0", 1_000, 1_000);
    for (let index = 1; index <= 512; index += 1) {
      registerDestinationFolder(`/downloads/${index}`, 1_000);
      registerPublishedFile(`/downloads/${index}/file`, `/downloads/${index}`, 1_000, 1_000);
    }
    expect(resolveDestinationFolder(oldestDestination, 1_000)).toBeNull();
    expect(consumePublishedFile(oldestDrag, 1_000)).toBeNull();
  });
});
