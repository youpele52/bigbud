export type BrowserUploadErrorCode =
  | "InvalidTransferId"
  | "InvalidMetadata"
  | "SizeLimit"
  | "UnsafePath"
  | "InvalidOwnerMarker"
  | "InvalidOffset"
  | "InvalidEntry"
  | "ChunkTooLarge"
  | "HashMismatch"
  | "Incomplete"
  | "AlreadyConsumed"
  | "StorageFull";

export class BrowserUploadError extends Error {
  override readonly name = "BrowserUploadError";
  constructor(readonly code: BrowserUploadErrorCode) {
    super(code);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function browserUploadError(code: BrowserUploadErrorCode): BrowserUploadError {
  return new BrowserUploadError(code);
}
