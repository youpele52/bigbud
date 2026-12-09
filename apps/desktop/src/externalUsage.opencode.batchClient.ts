import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type {
  OpenCodeBatchInput,
  OpenCodeBatchOutput,
} from "./externalUsage.opencode.worker.batch.ts";

/** A single-flight client. The desktop scan scheduler serializes range/file requests. */
export class OpenCodeBatchClient {
  private worker: Worker | null = null;
  private pending: ((result: OpenCodeBatchOutput | null) => void) | null = null;

  constructor(
    private readonly create = () =>
      new Worker(join(__dirname, "externalUsage.opencode.worker.cjs"), {
        workerData: { kind: "local-history-opencode-session" },
      }),
  ) {}

  close() {
    const worker = this.worker;
    this.worker = null;
    this.pending?.(null);
    if (worker) void worker.terminate();
  }

  async read(
    input: OpenCodeBatchInput,
    signature: string,
    shouldContinue: () => boolean,
  ): Promise<OpenCodeBatchOutput | null> {
    if (!shouldContinue()) return null;
    if (this.pending) throw new Error("OpenCode batch requests must be serialized");
    let worker = this.worker;
    if (!worker) {
      try {
        worker = this.create();
      } catch {
        return null;
      }
      this.worker = worker;
      const current = worker;
      const failed = () => {
        if (this.worker === current) this.close();
      };
      worker.once("error", failed);
      worker.once("exit", failed);
      worker.on("message", (result: OpenCodeBatchOutput) => {
        if (this.worker === current) this.pending?.(result);
      });
    }
    worker.ref();
    return new Promise((resolve) => {
      const deadline = setTimeout(() => this.close(), 5_000);
      const cancel = setInterval(() => {
        if (!shouldContinue()) this.close();
      }, 25);
      this.pending = (result) => {
        clearTimeout(deadline);
        clearInterval(cancel);
        this.pending = null;
        worker.unref();
        resolve(result);
      };
      try {
        // oxlint-disable-next-line require-post-message-target-origin -- Local Node worker, not a Window.
        worker.postMessage({ input, signature });
      } catch {
        this.close();
      }
    });
  }
}

const shared = new OpenCodeBatchClient();
export const readOpenCodeWorkerPage = (
  input: OpenCodeBatchInput,
  signature: string,
  shouldContinue: () => boolean,
) => shared.read(input, signature, shouldContinue);
export const closeOpenCodeBatchWorker = () => shared.close();
