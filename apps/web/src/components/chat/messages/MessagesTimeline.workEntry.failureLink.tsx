import { useEffect, useState } from "react";
import {
  resolveExecutionTargetId,
  type ExecutionTargetId,
} from "@bigbud/contracts/core/baseSchemas";
import type { CommandTestSummary } from "@bigbud/contracts/orchestration/providerRuntime.payloads.ts";
import { commandTestFile } from "@bigbud/shared/workLogPresentation";
import { Button } from "../../ui/button";
import { openChatFileTarget } from "../common/chatFileTargets";

// A binding checks the command and its original workspace, not authorization.
// Opening still goes through the normal verified Files panel path.
export function FailedTestLink({
  command,
  location,
  workspaceRoot,
  executionTargetId,
}: {
  command: string;
  location: NonNullable<CommandTestSummary["failureLocation"]>;
  workspaceRoot: string;
  executionTargetId: ExecutionTargetId | undefined;
}) {
  const target = resolveExecutionTargetId(executionTargetId);
  const candidate = commandTestFile(command, workspaceRoot, target, location.line);
  const input = candidate?.bindingInput;
  const [verified, setVerified] = useState<{ input: string; binding: string } | null>(null);
  useEffect(() => {
    if (!input || !globalThis.crypto?.subtle) return;
    let current = true;
    void crypto.subtle
      .digest("SHA-256", new TextEncoder().encode(input))
      .then((bytes) => {
        const binding = Array.from(new Uint8Array(bytes), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("");
        if (current) setVerified({ input, binding });
      })
      .catch(() => {
        /* Keep counts only when the workspace cannot be verified. */
      });
    return () => {
      current = false;
    };
  }, [input]);
  if (!candidate || !verified || verified.input !== input || verified.binding !== location.binding)
    return null;
  return (
    <Button
      type="button"
      variant="link"
      size="sm"
      className="h-auto max-w-full justify-start p-0 text-xs"
      onClick={() =>
        openChatFileTarget(`${candidate.path}:${location.line}`, workspaceRoot, "file", target)
      }
    >
      <span className="truncate">
        Open failed test: {candidate.relative}:{location.line}
      </span>
    </Button>
  );
}
