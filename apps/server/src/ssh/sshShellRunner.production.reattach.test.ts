import { expect, it, vi } from "vitest";

import type { DispatchRecord } from "./sshOwnerPickerProof.client.session.bind.ts";
import { markUnsent } from "./sshOwnerPickerProof.client.session.queue.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";
import type { SshOwnerProductionRegistration } from "./sshOwnerProductionRegistry.ts";
import { ownerShellError } from "./sshShellRunner.owner.ts";
import { withProductionShellTarget } from "./sshShellRunner.production.ts";

/**
 * Git and the thread and provider shells ride `withProductionShellTarget`: a request that never
 * reached a lost owner runs once on the respawned owner (found live on a Linux VM, where every
 * queued Git status failed `ownerUnavailable` while the owner restarted). A request that reached
 * the owner and is unsafe to repeat surfaces the loss instead.
 */
const TARGET = "ssh:host=devbox&transport=direct-ssh";

function registration(use: (binding: { dispatches?: DispatchRecord }) => Promise<string>) {
  return {
    handle: {
      target: (_: unknown, binding: { dispatches?: DispatchRecord }) => ({
        use: () => use(binding),
      }),
    },
    descriptorFor: async (targetId: string) => ({ targetId }) as never,
  } as unknown as SshOwnerProductionRegistration;
}
const lost = () => markUnsent(new PickerProofOwnerError("ownerUnavailable"));
const run = (bound: unknown) => (bound as { use: () => Promise<string> }).use();

it("runs a never-sent request once on the respawned owner", async () => {
  const first = registration(async () => Promise.reject(lost()));
  const ran = vi.fn(async () => "ran");
  const second = registration(ran);
  let current: SshOwnerProductionRegistration | undefined = first;
  setTimeout(() => (current = second), 20);
  await expect(withProductionShellTarget(() => current, TARGET, run)).resolves.toBe("ran");
  expect(ran).toHaveBeenCalledTimes(1);
});

it("never repeats an unsafe request that reached the owner", async () => {
  const first = registration(async ({ dispatches }) => {
    dispatches!.unsafe = true;
    throw lost();
  });
  const ran = vi.fn(async () => "ran");
  let current: SshOwnerProductionRegistration | undefined = first;
  setTimeout(() => (current = registration(ran)), 20);
  await expect(withProductionShellTarget(() => current, TARGET, run)).rejects.toMatchObject({
    code: "ownerUnavailable",
  });
  expect(ran).not.toHaveBeenCalled();
});

it("refuses at once, typed, when no owner is open and none was lost", async () => {
  await expect(withProductionShellTarget(() => undefined, TARGET, run)).rejects.toMatchObject({
    name: "ProductionShellUnavailableError",
  });
});

it("tells a command lost in flight from one that never started", () => {
  expect(ownerShellError(lost(), TARGET)).toContain("was not started on devbox");
  const inFlight = ownerShellError(new PickerProofOwnerError("ownerUnavailable"), TARGET);
  expect(inFlight).toContain("check its result");
  expect(inFlight).not.toContain("was not started");
});
