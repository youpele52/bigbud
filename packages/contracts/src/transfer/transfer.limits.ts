/** Protocol and manager limits shared by callers and transfer handlers. */
export const TRANSFER_MAX_ENTRIES = 100_000;
export const TRANSFER_MAX_TOTAL_BYTES = 1024 ** 4;
export const TRANSFER_DIRECT_SSH_MAX_FILE_BYTES = 256 * 1024 * 1024;
export const TRANSFER_PROGRESS_THRESHOLD_BYTES = 10 * 1024 * 1024;
export const TRANSFER_RESUME_WINDOW_MS = 24 * 60 * 60 * 1000;
export const TRANSFER_PAUSE_LEASE_MS = 10 * 60 * 1000;
export const TRANSFER_MAX_JOBS_PER_TARGET = 2;
export const TRANSFER_MAX_FILES_IN_FLIGHT = 4;
export const TRANSFER_LARGE_FILE_BYTES = 64 * 1024 * 1024;
export const TRANSFER_UPLOAD_PART_BYTES = 4 * 1024 * 1024;
/** Server-disk staging cap for the browser upload fallback; larger files are refused. */
export const TRANSFER_BROWSER_UPLOAD_MAX_BYTES = 256 * 1024 * 1024;
export const TRANSFER_FRAME_LITERAL_MAX_BYTES = 256 * 1024;
export const TRANSFER_FRAME_BATCH_MAX_BYTES = 768 * 1024;
export const TRANSFER_CREDIT_WINDOW_BYTES = 8 * 1024 * 1024;
