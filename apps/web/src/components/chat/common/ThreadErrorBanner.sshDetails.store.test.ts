import { describe, expect, it } from "vitest";

import { sshErrorToastData } from "../../remote/SshErrorDetailsDialog.store";
import {
  recordThreadErrorSshDetails,
  useThreadErrorSshDetailsStore,
} from "./ThreadErrorBanner.sshDetails.store";

const sshError = (raw: string) =>
  Object.assign(new Error("The SSH connection failed."), {
    ssh: { reason: "failed", details: { target: "ssh:host=box", raw } },
  });

describe("structured SSH details for thread errors and toasts", () => {
  it("records a refused send's details for its error text and clears them otherwise", () => {
    recordThreadErrorSshDetails("t1", "The SSH connection failed.", sshError("Permission denied."));
    expect(useThreadErrorSshDetailsStore.getState().byThread.t1).toEqual({
      message: "The SSH connection failed.",
      details: { target: "ssh:host=box", raw: "Permission denied." },
    });
    recordThreadErrorSshDetails("t1", "Other failure.", new Error("Other failure."));
    expect(useThreadErrorSshDetailsStore.getState().byThread.t1).toBeUndefined();
  });

  it("adds Show details to a toast only for an error with the structured payload", () => {
    const content = { title: "Action failed", message: "The SSH connection failed." };
    expect(sshErrorToastData(sshError("Permission denied."), content).secondaryAction?.label).toBe(
      "Show details",
    );
    expect(sshErrorToastData(new Error("plain"), content)).toEqual({});
  });
});
