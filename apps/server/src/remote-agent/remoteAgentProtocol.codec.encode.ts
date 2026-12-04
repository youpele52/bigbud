import { encodeServiceLeaseFrame } from "./remoteAgentProtocol.codec.serviceLease.ts";
import type { RemoteAgentServiceLeaseFrame } from "./remoteAgentProtocol.serviceLease.ts";
import {
  type RemoteAgentCapability,
  type RemoteAgentCancelRequest,
  type RemoteAgentCancelResponse,
  type RemoteAgentClientHello,
  type RemoteAgentDiagnosticRequest,
  type RemoteAgentDiagnosticResponse,
  type RemoteAgentFrame,
  type RemoteAgentHello,
  type RemoteAgentProtocolError,
} from "./remoteAgentProtocol.ts";
import { WireWriter } from "./remoteAgentProtocol.codec.wire.ts";
import { AGENT_HELLO_PROCESS_FIELDS } from "./remoteAgentProtocol.codec.pty.lifecycle.ts";
import { encodeTableExtension } from "./remoteAgentProtocol.codec.table.ts";
import { encodeWorkspaceFrame } from "./remoteAgentProtocol.codec.workspace.encode.ts";
import { encodeProcessFrame } from "./remoteAgentProtocol.codec.process.encode.ts";
import { encodePtyFrame } from "./remoteAgentProtocol.codec.pty.encode.ts";
import { encodeResourceCleanupFrame } from "./remoteAgentProtocol.codec.resourceCleanup.ts";
import { encodeTransferFrame } from "./remoteAgentProtocol.codec.transfer.ts";
import { encodeTerminalAgentFrame } from "./remoteAgentProtocol.codec.terminalAgent.ts";
import {
  encodeSupervisorShutdownRequest,
  encodeSupervisorShutdownResponse,
} from "./remoteAgentProtocol.codec.control.ts";

function encodeClientHello(value: RemoteAgentClientHello): Uint8Array {
  const writer = new WireWriter();
  writer.fieldUint(1, value.protocolMajor);
  writer.fieldUint(2, value.protocolMinor);
  writer.fieldString(3, value.clientInstanceId);
  writer.fieldString(4, value.connectionId);
  writer.fieldString(5, value.serverNonce);
  writer.fieldUint(6, value.maxFrameBytes);
  return writer.finish();
}

function encodeCapability(value: RemoteAgentCapability): Uint8Array {
  const writer = new WireWriter();
  writer.fieldString(1, value.name);
  writer.fieldUint(2, value.major);
  writer.fieldUint(3, value.minor);
  return writer.finish();
}

function encodeAgentHello(value: RemoteAgentHello): Uint8Array {
  const writer = new WireWriter();
  writer.fieldUint(1, value.protocolMajor);
  writer.fieldUint(2, value.protocolMinor);
  writer.fieldString(3, value.agentVersion);
  writer.fieldString(4, value.buildDigest);
  writer.fieldString(5, value.os);
  writer.fieldString(6, value.architecture);
  writer.fieldString(7, value.agentInstanceId);
  writer.fieldString(8, value.agentEpoch);
  for (const capability of value.capabilities) {
    writer.fieldBytes(9, encodeCapability(capability));
  }
  writer.fieldUint(10, value.maxFrameBytes);
  writer.fieldUint(11, value.maxOperationOutputBytes);
  writer.fieldUint(12, value.maxJournalBytes);
  writer.bytes.push(...encodeTableExtension(AGENT_HELLO_PROCESS_FIELDS, value));
  return writer.finish();
}

function encodeDiagnosticRequest(value: RemoteAgentDiagnosticRequest): Uint8Array {
  const writer = new WireWriter();
  writer.fieldString(1, value.requestId);
  writer.fieldString(2, value.operationId);
  writer.fieldBytes(3, value.requestDigest);
  writer.fieldString(4, value.workspaceHandle);
  writer.fieldUint(5, value.deadlineUnixMs);
  writer.fieldString(6, value.kind);
  return writer.finish();
}

function encodeDiagnosticResponse(value: RemoteAgentDiagnosticResponse): Uint8Array {
  const writer = new WireWriter();
  writer.fieldString(1, value.requestId);
  writer.fieldString(2, value.operationId);
  writer.fieldBool(3, value.accepted);
  writer.fieldBool(4, value.terminal);
  writer.fieldString(5, value.message);
  return writer.finish();
}

function encodeCancelRequest(value: RemoteAgentCancelRequest): Uint8Array {
  const writer = new WireWriter();
  writer.fieldString(1, value.requestId);
  writer.fieldString(2, value.operationId);
  return writer.finish();
}

function encodeCancelResponse(value: RemoteAgentCancelResponse): Uint8Array {
  const writer = new WireWriter();
  writer.fieldString(1, value.requestId);
  writer.fieldString(2, value.operationId);
  writer.fieldBool(3, value.cancelled);
  writer.fieldBool(4, value.terminal);
  writer.fieldString(5, value.detail);
  return writer.finish();
}

function encodeProtocolError(value: RemoteAgentProtocolError): Uint8Array {
  const writer = new WireWriter();
  writer.fieldString(1, value.requestId);
  writer.fieldString(2, value.code);
  writer.fieldString(3, value.message);
  return writer.finish();
}

export function encodeFramePayload(frame: RemoteAgentFrame): Uint8Array {
  const writer = new WireWriter();
  if (frame.type.startsWith("serviceLease")) {
    const encoded = encodeServiceLeaseFrame(frame as RemoteAgentServiceLeaseFrame);
    writer.fieldMessage(encoded.field, encoded.value);
    return writer.finish();
  }
  if (frame.type.startsWith("resourceCleanup")) {
    const cleanupFrame = encodeResourceCleanupFrame(
      frame as import("./remoteAgentProtocol.resourceCleanup.ts").RemoteAgentResourceCleanupFrame,
    );
    writer.fieldMessage(cleanupFrame.field, cleanupFrame.value);
    return writer.finish();
  }
  const agentFrame = encodeTerminalAgentFrame(frame);
  if (agentFrame) {
    writer.fieldMessage(agentFrame.field, agentFrame.value);
    return writer.finish();
  }
  if (frame.type.startsWith("transfer")) {
    const transferFrame = encodeTransferFrame(frame);
    if (transferFrame) {
      writer.fieldMessage(transferFrame.field, transferFrame.value);
      return writer.finish();
    }
  }
  const workspaceFrame = encodeWorkspaceFrame(frame);
  if (workspaceFrame) {
    writer.fieldMessage(workspaceFrame.field, workspaceFrame.value);
    return writer.finish();
  }
  const processFrame = encodeProcessFrame(frame);
  if (processFrame) {
    writer.fieldMessage(processFrame.field, processFrame.value);
    return writer.finish();
  }
  const ptyFrame = encodePtyFrame(frame);
  if (ptyFrame) {
    writer.fieldMessage(ptyFrame.field, ptyFrame.value);
    return writer.finish();
  }
  switch (frame.type) {
    case "clientHello":
      writer.fieldMessage(1, encodeClientHello(frame.value));
      break;
    case "agentHello":
      writer.fieldMessage(2, encodeAgentHello(frame.value));
      break;
    case "diagnosticRequest":
      writer.fieldMessage(3, encodeDiagnosticRequest(frame.value));
      break;
    case "diagnosticResponse":
      writer.fieldMessage(4, encodeDiagnosticResponse(frame.value));
      break;
    case "cancelRequest":
      writer.fieldMessage(5, encodeCancelRequest(frame.value));
      break;
    case "cancelResponse":
      writer.fieldMessage(6, encodeCancelResponse(frame.value));
      break;
    case "protocolError":
      writer.fieldMessage(7, encodeProtocolError(frame.value));
      break;
    case "supervisorShutdownRequest":
      writer.fieldMessage(33, encodeSupervisorShutdownRequest(frame.value));
      break;
    case "supervisorShutdownResponse":
      writer.fieldMessage(34, encodeSupervisorShutdownResponse(frame.value));
      break;
  }
  return writer.finish();
}
