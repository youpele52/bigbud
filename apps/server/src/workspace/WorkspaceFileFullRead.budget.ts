/**
 * Server-wide memory budget for E4b full reads (review finding 1). A full read holds the
 * file's bytes, then its decoded text, then (after the preview is built and the budget given
 * back) the text and its JSON reply while the reply is sent. So a read is charged
 * `FULL_READ_MEMORY_FACTOR` times its size: enough for the peak of either phase (bytes and
 * text while decoding; text and JSON while sending, the bytes being freed), which keeps the
 * charge honest without tying the budget to the RPC layer's write. A read takes its charge
 * after its first part (when the size is known). At most `FULL_READ_MAX_LARGE_READS` reads of
 * files above `FULL_READ_LARGE_BYTES` and `FULL_READ_MAX_IN_FLIGHT_BYTES` of estimated
 * memory run at once; others wait in arrival order, up to `FULL_READ_BUDGET_WAIT_MS`, then
 * fail typed (`WorkspaceFullReadBusyError`).
 *
 * @module WorkspaceFileFullRead.budget
 */

const MiB = 1024 * 1024;
export const FULL_READ_LARGE_BYTES = 64 * MiB;
export const FULL_READ_MAX_LARGE_READS = 2;
/** Estimated memory, not file bytes: about 340 MiB of files at once. */
export const FULL_READ_MAX_IN_FLIGHT_BYTES = 1024 * MiB;
/** Memory per file byte: the bytes, plus the decoded text or the JSON reply (see above). */
export const FULL_READ_MEMORY_FACTOR = 3;
export const FULL_READ_BUDGET_WAIT_MS = 30_000;

/** Too many large files are being read at once (or a host crowded this read out). */
export class WorkspaceFullReadBusyError extends Error {
  readonly _tag = "WorkspaceFullReadBusyError";
  constructor(detail = "Too many large files are being opened at once.") {
    super(`${detail} Try again in a moment.`);
    this.name = "WorkspaceFullReadBusyError";
  }
}

interface BudgetLimits {
  /** Files above this many bytes are "large". */
  readonly largeBytes: number;
  readonly maxLarge: number;
  /** Estimated memory in flight. */
  readonly maxBytes: number;
  readonly waitMs: number;
  /** Charge per file byte (1 for a plain counter). */
  readonly memoryFactor?: number;
}

interface Waiter {
  readonly bytes: number;
  readonly large: boolean;
  readonly admit: (release: () => void) => void;
}

export class FullReadBudget {
  private inFlight = 0;
  private large = 0;
  private readonly waiters: Waiter[] = [];

  constructor(
    private readonly limits: BudgetLimits = {
      largeBytes: FULL_READ_LARGE_BYTES,
      maxLarge: FULL_READ_MAX_LARGE_READS,
      maxBytes: FULL_READ_MAX_IN_FLIGHT_BYTES,
      waitMs: FULL_READ_BUDGET_WAIT_MS,
      memoryFactor: FULL_READ_MEMORY_FACTOR,
    },
  ) {}

  /** Charged memory and large reads currently held (for tests and diagnostics). */
  usage() {
    return { inFlight: this.inFlight, large: this.large, waiting: this.waiters.length };
  }

  /** Waits for room for a file of `fileBytes`; the returned function gives it back (once). */
  async acquire(fileBytes: number, signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    const large = fileBytes > this.limits.largeBytes;
    // A file larger than the whole budget still runs, alone.
    const size = Math.min(fileBytes * (this.limits.memoryFactor ?? 1), this.limits.maxBytes);
    if (this.waiters.length === 0 && this.fits(size, large)) return this.take(size, large);
    return new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter = {
        bytes: size,
        large,
        admit: (release) => {
          cleanup();
          resolve(release);
        },
      };
      const timer = setTimeout(() => {
        remove();
        reject(new WorkspaceFullReadBusyError());
      }, this.limits.waitMs);
      timer.unref?.();
      const onAbort = () => {
        remove();
        reject(signal?.reason);
      };
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const remove = () => {
        cleanup();
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        this.pump();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiters.push(waiter);
    });
  }

  private fits(bytes: number, large: boolean): boolean {
    if (large && this.large >= this.limits.maxLarge) return false;
    return this.inFlight === 0 || this.inFlight + bytes <= this.limits.maxBytes;
  }

  private take(bytes: number, large: boolean): () => void {
    this.inFlight += bytes;
    if (large) this.large += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.inFlight -= bytes;
      if (large) this.large -= 1;
      this.pump();
    };
  }

  /** Admits waiters in arrival order while the first one fits. */
  private pump(): void {
    while (this.waiters.length > 0 && this.fits(this.waiters[0]!.bytes, this.waiters[0]!.large)) {
      const next = this.waiters.shift()!;
      // Reserved now, so a later arrival can't take the room before the waiter resumes.
      next.admit(this.take(next.bytes, next.large));
    }
  }
}

/** The process-wide budget every full read shares. */
export const fullReadBudget = new FullReadBudget();
