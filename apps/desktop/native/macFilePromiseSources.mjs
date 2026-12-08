/**
 * Every Objective-C++ source the macOS file-promise addon is compiled from. The addon links with
 * `-undefined dynamic_lookup`, so a source left out here would only fail when the addon loads.
 * The proof source is always compiled; `-DBIGBUD_FILE_PROMISE_PROOF` turns its exports on.
 */
export const MAC_FILE_PROMISE_SOURCES = [
  "macosFilePromise.mm",
  "macosFilePromise.inApp.mm",
  "macosFilePromise.dragImage.mm",
  "macosFilePromise.publish.mm",
  "macosFilePromise.proof.mm",
];
