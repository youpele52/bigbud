import { Schema } from "effect";
import {
  ClientOrchestrationCommand as ClientOrchestrationCommandSchema,
  DispatchableClientOrchestrationCommand as DispatchableClientOrchestrationCommandSchema,
  ThreadPinCommand,
  ThreadShellRunCommand,
  ThreadTurnStartCommand,
  ThreadUnpinCommand,
} from "./orchestration.commands.client";
import { ProjectCreateCommand } from "./orchestration.commands.client.project";
import { ThreadTurnStartBootstrap as ThreadTurnStartBootstrapSchema } from "./orchestration.commands.client.bootstrap";
import {
  ClientThreadMessageSubmitCommand,
  ThreadMessageSubmitCommand,
} from "./orchestration.commands.client.messageSubmit";
import { InternalOrchestrationCommand as InternalOrchestrationCommandSchema } from "./orchestration.commands.internal";

export const ClientOrchestrationCommand = ClientOrchestrationCommandSchema;
export type ClientOrchestrationCommand = typeof ClientOrchestrationCommandSchema.Type;
export const DispatchableClientOrchestrationCommand = DispatchableClientOrchestrationCommandSchema;
export type DispatchableClientOrchestrationCommand =
  typeof DispatchableClientOrchestrationCommandSchema.Type;
export {
  ClientThreadMessageSubmitCommand,
  ProjectCreateCommand,
  ThreadPinCommand,
  ThreadShellRunCommand,
  ThreadMessageSubmitCommand,
  ThreadTurnStartCommand,
  ThreadUnpinCommand,
};
export const ThreadTurnStartBootstrap = ThreadTurnStartBootstrapSchema;
export type ThreadTurnStartBootstrap = typeof ThreadTurnStartBootstrapSchema.Type;
export const InternalOrchestrationCommand = InternalOrchestrationCommandSchema;
export type InternalOrchestrationCommand = typeof InternalOrchestrationCommandSchema.Type;

export const OrchestrationCommand = Schema.Union([
  DispatchableClientOrchestrationCommandSchema,
  InternalOrchestrationCommandSchema,
]);
export type OrchestrationCommand = typeof OrchestrationCommand.Type;
