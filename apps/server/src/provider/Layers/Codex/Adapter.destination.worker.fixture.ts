import { expect, vi } from "vitest";
import { interpretWorkspaceRequest } from "../../../workspace-access/WorkspaceTaskIntent.ts";
import type {
  isolatedWorkerRuntime,
  WorkspaceWorkerJob,
} from "../../../workspace-access/WorkspaceWorker.runtime.ts";

// Exercise the real isolated process and inspect the wire input, not just the
// string passed to the manager. The target and capabilities stay identical.
export async function checkProposalObjectives(
  worker: NonNullable<ReturnType<typeof isolatedWorkerRuntime>>,
  cwd: string,
  model: string,
  read: WorkspaceWorkerJob["read"],
  proposal: { destinationId: string; expected: string; replacement: string },
  enqueue: (
    read: { name: "destination_read"; args: { destinationId: string } },
    proposalCall: { name: "destination_propose"; args: typeof proposal },
  ) => void,
  requests: string[],
) {
  proposal.destinationId = "assigned-review";
  const objectives = ["correct spelling", "replace red with blue"];
  for (const [index, detail] of objectives.entries()) {
    const parsed = interpretWorkspaceRequest({
      threadId: "fixture",
      messageId: "message",
      commandId: "client",
      sourceSequence: 1,
      turnSequence: 2,
      text: `create a thread in Target to edit main.ts to ${detail}`,
    });
    const objective = parsed.kind === "new" && parsed.clauses[0]?.objective;
    if (!objective) throw new Error("Expected a validated correction");
    const propose = vi.fn(async () => {});
    const first = requests.length;
    enqueue(
      { name: "destination_read", args: { destinationId: proposal.destinationId } },
      { name: "destination_propose", args: proposal },
    );
    const reviewed = await worker.run(
      {
        target: { cwd, model },
        objective,
        guidance: "Use project spelling rules.",
        workerId: `worker-proposal-${index}`,
        assignmentId: `job-${index + 2}`,
        backendId: "offline",
        revision: 1,
        destinationId: proposal.destinationId,
        check: async () => {},
        read,
        propose,
      },
      AbortSignal.timeout(10000),
    );
    expect(reviewed).toBe("done");
    expect(propose).toHaveBeenCalledExactlyOnceWith(
      "worker-version",
      "review this",
      expect.any(AbortSignal),
    );
    const body = JSON.parse(requests[first]!);
    const task = JSON.stringify(
      body.input.filter((item: { role?: string }) => item.role === "user"),
    );
    expect(task).toContain(`edit main.ts to ${detail}`);
    expect(task).not.toContain(objectives[1 - index]!);
    expect(task).not.toMatch(/outside-text|create a thread|project-text/);
    expect(task).toContain("Use project spelling rules.");
    expect(JSON.stringify(body.instructions ?? "")).not.toContain(detail);
    const tools = JSON.stringify(body.tools);
    expect(tools).toContain("destination_propose");
    expect(tools).not.toMatch(
      /home_read|destination_edit|destination_copy|destination_create|destination_list/,
    );
  }
}
