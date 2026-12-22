import * as Schema from "effect/Schema";
import type { NativeRequest } from "../delivery/native.ts";

/** A bounded refusal from the native worker, carrying only its stable code. */
export class WorkerRefusal extends Error {}

const nullable = Schema.NullOr(Schema.String);
export const InstallationProof = Schema.Struct({
  installation_id: Schema.String,
  tool: Schema.String,
  installer: Schema.String,
  launcher_path: Schema.String,
  canonical_target: Schema.String,
  observed_version: nullable,
  package_id: nullable,
  manager_path: nullable,
  manager_identity: nullable,
  source: nullable,
  scope: nullable,
  prefix: nullable,
  channel: nullable,
  pinned: Schema.Boolean,
  ownership_proof: Schema.String,
  evidence_digest: Schema.String,
  update_style: Schema.NullOr(Schema.Literals(["side_by_side", "in_place"])),
  user_command: Schema.optional(nullable),
});
export type InstallationProof = typeof InstallationProof.Type;
/** The installation is updated by a command the user typed. */
export const usesOwnCommand = (proof: InstallationProof) => proof.installer === "user_command";
/** The worker's word for a version nobody can read. */
export const unknownVersion = "latest";

export const Candidate = Schema.Struct({
  version: Schema.String,
  digest: Schema.String,
  source: Schema.String,
  channel: Schema.String,
  compatible: Schema.Boolean,
  pinned: Schema.Boolean,
  exact_package_id: nullable,
});
export type Candidate = typeof Candidate.Type;

const Identified = Schema.Struct({
  proof: Schema.NullOr(InstallationProof),
  reason_code: nullable,
  update_enabled: Schema.Boolean,
  auto_install_enabled: Schema.Boolean,
  installer_label: Schema.String,
  command: Schema.Array(Schema.String),
  release_url: nullable,
  release_format: Schema.NullOr(Schema.Literals(["json", "text"])),
});
export type Identified = typeof Identified.Type;

const Offered = Schema.Struct({
  status: Schema.Literals(["available", "current", "pinned", "updates_disabled", "unsupported"]),
  candidate: Schema.NullOr(Candidate),
  reason_code: nullable,
});
export type Offered = typeof Offered.Type;

const Usage = Schema.Struct({
  confirmed: Schema.Boolean,
  processes: Schema.Array(
    Schema.Struct({
      pid: Schema.Number,
      start_time: Schema.Number,
      class: Schema.Literals(["managed_service", "bigbud", "other"]),
      name: Schema.String,
    }),
  ),
});
export type Usage = typeof Usage.Type;

export const PreviewResult = Schema.Struct({
  changes: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      from: nullable,
      to: Schema.String,
      kind: Schema.Literals(["requested", "dependency", "dependent"]),
    }),
  ),
  services: Schema.Array(Schema.String),
  services_shared: Schema.Boolean,
  digest: Schema.String,
  keeps_old_copy: Schema.Boolean,
});
export const VerifyResult = Schema.Struct({
  version: Schema.String,
  newer_than_approved: Schema.Boolean,
  proof: InstallationProof,
});
export const RestartResult = Schema.Struct({
  status: Schema.Literals(["restarted", "already_current", "not_running", "not_owned"]),
  version: nullable,
});

export const StepFailure = Schema.Struct({
  code: Schema.String,
  stage: Schema.String,
  exit_code: Schema.NullOr(Schema.Number),
  output: nullable,
  truncated: Schema.Boolean,
});
export type StepFailure = typeof StepFailure.Type;

const StepKind = Schema.Literals([
  "refresh",
  "preview",
  "snapshot",
  "install",
  "verify",
  "restart_service",
  "restore",
]);
export type StepKind = typeof StepKind.Type;
const StepStatus = Schema.Struct({
  operation_id: Schema.String,
  step: Schema.NullOr(StepKind),
  attempt: Schema.Number,
  state: Schema.Literals(["absent", "running", "succeeded", "failed", "unknown"]),
  started_at_ms: Schema.NullOr(Schema.Number),
  result: Schema.Unknown,
  failure: Schema.NullOr(StepFailure),
});
export type StepStatus = typeof StepStatus.Type;

const Reply = Schema.Struct({
  outcome: Schema.Struct({ kind: Schema.String, data: Schema.optional(Schema.Unknown) }),
});
const Refusal = Schema.Struct({
  outcome: Schema.Struct({
    kind: Schema.Literal("error"),
    data: Schema.Struct({ code: Schema.String }),
  }),
});

async function ask<S extends Schema.Decoder<unknown>>(
  request: NativeRequest,
  action: string,
  input: Record<string, unknown>,
  kind: string,
  schema: S,
): Promise<S["Type"]> {
  const response = await request({ protocol_version: 1, owner_generation: 1, action, input });
  if (Schema.is(Refusal)(response)) throw new WorkerRefusal(response.outcome.data.code);
  const { outcome } = Schema.decodeUnknownSync(Reply)(response);
  if (outcome.kind !== kind) throw new WorkerRefusal("unexpected_reply");
  return Schema.decodeUnknownSync(schema)(outcome.data);
}

/** Read-only questions, answered by the worker that has no access to the update journal. */
export const identify = (
  request: NativeRequest,
  input: {
    installation_id: string;
    tool: string;
    launcher_path: string;
    manager_path: string | null;
    /** Replaces whatever installer this copy came from. */
    user_command?: string;
  },
) => ask(request, "identify", input, "identified", Identified);
export const offer = (
  request: NativeRequest,
  installation: InstallationProof,
  metadata: string | null,
) => ask(request, "offer", { installation, metadata }, "offered", Offered);
export const usage = (request: NativeRequest, installation: InstallationProof) =>
  ask(request, "usage", { installation, server_pid: process.pid }, "usage", Usage);

/** Journaled steps. `begin` returns at once; only `status` says what happened. */
export const begin = (
  request: NativeRequest,
  input: {
    operation_id: string;
    attempt: number;
    step: {
      kind: StepKind;
      installation: InstallationProof;
      candidate: Candidate;
      approved_digest: string | null;
      grant: Record<string, unknown> | null;
    };
  },
) => ask(request, "begin", input, "step", StepStatus);
export const status = (request: NativeRequest, operationId: string) =>
  ask(request, "status", { operation_id: operationId }, "step", StepStatus);
export const acknowledge = (
  request: NativeRequest,
  operationId: string,
  purge: { output: boolean; snapshot: boolean },
) =>
  ask(
    request,
    "acknowledge",
    { operation_id: operationId, purge_output: purge.output, purge_snapshot: purge.snapshot },
    "acknowledged",
    Schema.Unknown,
  );
