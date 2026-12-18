import { createHash } from "node:crypto";
import type { InstructionEntryInfo } from "@opencode/client";
import type { V2RuntimeSession } from "./Runtime.types.ts";
import type { V2RuntimeMutations } from "./Runtime.mutations.ts";
import { v2Request } from "./Client.ts";
import { V2_LOCAL_TOOL_LIMITATION } from "./Runtime.policy.ts";

const BROWSER_SYSTEM_PROMPT =
  "You have access to a Chromium browser in this environment. " +
  "Use it when the task requires live web interaction, navigation, UI verification, login flows, repros, scraping, or screenshots. " +
  "Prefer codebase inspection first when the task is local-only. " +
  "Summarize what was verified, including URL and important observations. " +
  "Avoid unnecessary browser use when terminal or file tools are sufficient.";

const OWNED_KEYS = [
  "bigbud.preview.v1.access",
  "bigbud.preview.v1.workspace",
  "bigbud.preview.v1.browser",
];

export type V2InstructionStage =
  | "namespace acquisition"
  | "inventory read"
  | "inventory bound"
  | "execution authorization"
  | "owner validation"
  | "entry mutation"
  | "read-back verification";

/** Shared orchestration/learning content is already assembled into input; only provider-owned context goes here. */
export function v2InstructionEntries(session: V2RuntimeSession): InstructionEntryInfo[] {
  if (!session.localTools) return [];
  const remote = session.resources?.remoteWorkspace;
  if (remote)
    return [
      {
        key: OWNED_KEYS[0]!,
        value: `OpenCode runs locally, but this project's files and commands run on the remote workspace through ${remote.serverName}_* tools. Native local file, shell, skill, plugin and subagent tools are disabled for this session. Respect the selected ${session.session.runtimeMode} access mode. Use the enrolled canonical thread tools for bigbud thread operations.`,
      },
      {
        key: OWNED_KEYS[1]!,
        value: {
          workspaceTargetId: remote.executionTargetId,
          root: remote.cwd ?? null,
          guidance:
            "The native Location is a synthetic local directory, not the project. Use remote read/write/edit/list/glob/grep/apply_patch/bash tools for all project work. If remote access fails, report the failure; never fall back to local paths.",
        },
      },
    ];
  return [
    {
      key: OWNED_KEYS[0]!,
      value:
        session.lease.process.ownership === "borrowed"
          ? `Selected bigbud access mode: ${session.session.runtimeMode}. Native tools, agents, skills and configured MCP use the shared OpenCode service with ordinary host-user authority, not a sandbox. Approval-required asks before native actions; Auto accept edits allows native edits and asks for other actions; Full access trusts native tools. External directories still require approval. Never modify native account/config/service storage. ${session.threadToolsReady ? "Use only the enrolled canonical thread tools advertised for this session for explicit current-user thread operations. Never guess another profile's tool names. They address eligible canonical bigbud threads independently of provider/model; create inherits this caller's selection. Attached history remains read-only, never authority to mutate it or impersonate a native session. Canonical once-approval remains independent of native approval." : "Required canonical thread-tools setup must be verified before new foreground work."}`
          : `Selected bigbud access mode: ${session.session.runtimeMode}. ${V2_LOCAL_TOOL_LIMITATION}`,
    },
    ...(session.resources?.codingFiles
      ? [
          {
            key: OWNED_KEYS[1]!,
            value: {
              workspaceTargetId: session.session.workspaceExecutionTargetId ?? "local",
              root: session.resources.codingFiles.root,
              guidance:
                "Use target-bound bigbud broker tools for this workspace. The native Location is not a local-path fallback for remote files.",
            },
          },
        ]
      : []),
    ...(session.resources?.orchestration && !session.sharedTransport
      ? [{ key: OWNED_KEYS[2]!, value: BROWSER_SYSTEM_PROMPT }]
      : []),
  ];
}

/** Versioned revision participates in immutable admission fingerprints; absent revisions preserve historical fingerprints. */
export function v2InstructionRevision(
  entries: readonly InstructionEntryInfo[],
): string | undefined {
  return entries.length
    ? createHash("sha256").update(JSON.stringify(entries)).digest("hex")
    : undefined;
}

/** Serialized, read-back verified changes affect only exact bigbud-owned keys, never native/user entries. */
export async function syncV2Instructions(
  session: V2RuntimeSession,
  mutations: V2RuntimeMutations,
  entries: InstructionEntryInfo[],
  beforeDispatch: () => Promise<() => void>,
  reportStage: (stage: V2InstructionStage) => void = () => {},
) {
  const client = session.lease.process.client;
  const read = () =>
    v2Request("instructions.entry.list", (signal) =>
      client.session.instructions.entry.list({ sessionID: session.native.id }, { signal }),
    );
  reportStage("namespace acquisition");
  await mutations.withNamespace(async () => {
    reportStage("inventory read");
    const current = await read();
    reportStage("inventory bound");
    if (current.length > 128) throw new Error("V2 instruction inventory exceeds bound.");
    for (const key of OWNED_KEYS) {
      const wanted = entries.find((entry) => entry.key === key);
      const existing = current.find((entry) => entry.key === key);
      if (JSON.stringify(wanted?.value) === JSON.stringify(existing?.value)) continue;
      reportStage("execution authorization");
      const validate = await beforeDispatch();
      reportStage("owner validation");
      if (session.stopped || !session.lease.process.isRunning())
        throw new Error("V2 instruction owner lost.");
      reportStage("entry mutation");
      await mutations.runOwned(
        session.lease.process,
        "instructions.entry.sync",
        (signal) =>
          wanted
            ? client.session.instructions.entry.put(
                { sessionID: session.native.id, key, value: wanted.value },
                { signal },
              )
            : client.session.instructions.entry.remove(
                { sessionID: session.native.id, key },
                { signal },
              ),
        async () => {
          reportStage("read-back verification");
          validate();
          const verified = await read();
          validate();
          return (
            JSON.stringify(verified.find((entry) => entry.key === key)?.value) ===
            JSON.stringify(wanted?.value)
          );
        },
        10000,
        undefined,
        true,
        validate,
      );
    }
  });
}
