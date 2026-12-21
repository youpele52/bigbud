import { Effect } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { Schema } from "effect";
import { BrowserAction, ThreadId } from "@bigbud/contracts";

import { ServerConfig } from "../startup/config.ts";
import { handleHtmlRenderAction } from "./http.threadTools.htmlRender.ts";
import {
  handlePeerAction,
  handleRemoteAgentAction,
  handleSystemResourceAction,
} from "./http.threadTools.systemAndRemote.ts";
import {
  isThreadOrchestrationToolAuthorized,
  readThreadOrchestrationToolAuthByToken,
} from "../orchestration-tools/ThreadOrchestrationToolAuth.ts";
import { getThreadOrchestrationToolDispatcher } from "../orchestration-tools/ThreadOrchestrationToolDispatcher.ts";
import {
  readCapabilityGuide,
  searchCapabilities,
  type CapabilityGuideSection,
} from "../capabilities/CapabilityCatalog.operations.ts";
import { getEffectiveCapabilityCatalog } from "../capabilities/CapabilityCatalog.dynamic.ts";
import { decodeThreadToolRequest, ThreadToolRequestError } from "./http.threadTools.schema.ts";
import { handleCreateThreadAction } from "./http.threadTools.createThread.ts";
import {
  handleGetThreadStatusAction,
  handleListAvailableModelsAction,
  handleListPinnedThreadsAction,
  handleListThreadsAction,
} from "./http.threadTools.reads.ts";
import { findRemoteWorkspaceExecutions } from "../remote-workspace-bridge/remoteWorkspaceExecutions.ts";
import { runRemoteWorkspaceProcess } from "./http.threadTools.remoteWorkspace.ts";
import { handleSetElevatorSummaryAction } from "./http.threadTools.summary.ts";
import { handleRenameThreadAction } from "./http.threadTools.rename.ts";
import { handleOrganizationThreadAction } from "./http.threadTools.organization.ts";
import { enterThreadToolInvocation } from "../orchestration-tools/threadToolInvocationFlights.ts";
import {
  decodeComputerUseToolRequest,
  dispatchComputerUseToolRequest,
} from "../orchestration-tools/computerUseToolRequest.ts";
import { CALLER_INPUT_PARSE_OPTIONS } from "@bigbud/shared/callerInputParseOptions";

const THREAD_TOOLS_PATH = "/api/internal/thread-tools";
const decodeBrowserAction = Schema.decodeUnknownSync(BrowserAction, CALLER_INPUT_PARSE_OPTIONS);

export const threadOrchestrationToolsRouteLayer = HttpRouter.add(
  "POST",
  THREAD_TOOLS_PATH,
  Effect.suspend(() => {
    // Ends the in-process flight only when this handler fiber has ended (including interruption).
    let leave: (() => void) | undefined;
    return Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const token = request.headers["x-bigbud-thread-tool-token"];
      // Capture before body/auth/read-model I/O: Stop must fence requests already in flight.
      const executionOwner = token ? findRemoteWorkspaceExecutions(token) : undefined;
      const executionGeneration = executionOwner?.captureGeneration();
      const config = yield* ServerConfig;
      const dispatcher = getThreadOrchestrationToolDispatcher();
      if (!dispatcher) {
        return yield* new ThreadToolRequestError({
          status: 503,
          message: "Thread orchestration tools are not ready.",
        });
      }

      const body = yield* request.json.pipe(
        Effect.flatMap(decodeThreadToolRequest),
        Effect.mapError(
          () =>
            new ThreadToolRequestError({
              status: 400,
              message: "Invalid thread tool request.",
            }),
        ),
      );
      if (body.invocationId) {
        leave = enterThreadToolInvocation(body.invocationId);
        if (!leave)
          return yield* new ThreadToolRequestError({
            status: 409,
            message: "Thread tool invocation was abandoned by its caller.",
          });
      }

      if (!token) {
        return yield* new ThreadToolRequestError({
          status: 401,
          message: "Unauthorized thread tool request.",
        });
      }
      const authRecord = yield* Effect.tryPromise({
        try: () => readThreadOrchestrationToolAuthByToken({ stateDir: config.stateDir, token }),
        catch: () => null,
      });

      if (
        authRecord === null ||
        !isThreadOrchestrationToolAuthorized({
          record: authRecord,
          threadId: authRecord?.threadId ?? "",
          token,
        })
      ) {
        return yield* new ThreadToolRequestError({
          status: 401,
          message: "Unauthorized thread tool request.",
        });
      }
      const threadId = ThreadId.make(authRecord.threadId);
      // A token proves only the caller. Never treat a claimed report, attachment, or
      // invocation ID as permission to start work on the legacy routes.
      if (
        dispatcher.assignmentPolicy &&
        (body.action === "create_thread" ||
          body.action === "send_thread_message" ||
          (body.action === "peer" && body.peerTool === "delegate_to_host")) &&
        (yield* dispatcher.assignmentPolicy.restricted(
          threadId,
          body.action === "send_thread_message" ? body.threadId?.trim() : undefined,
          body.action === "create_thread" ? body.projectId?.trim() || undefined : undefined,
        ))
      )
        return yield* new ThreadToolRequestError({
          status: 403,
          message: "Scoped worker isolation is unavailable.",
        });
      const capabilityCatalog = getEffectiveCapabilityCatalog(threadId);
      if (body.action === "render_html")
        return yield* handleHtmlRenderAction({ dispatcher, threadId, body });

      if (
        body.action === "configure_system_resource_rules" ||
        body.action === "get_system_resources"
      )
        return yield* handleSystemResourceAction({ dispatcher, body });
      if (body.action === "remote_agent")
        return yield* handleRemoteAgentAction({ dispatcher, body });
      if (body.action === "peer") return yield* handlePeerAction({ dispatcher, threadId, body });

      if (body.action === "remote_workspace_process") {
        const result = yield* runRemoteWorkspaceProcess({
          callerThreadId: threadId,
          workspaceBinding: authRecord.workspaceBinding,
          executionOwner,
          executionGeneration,
          request: body,
        });
        return yield* HttpServerResponse.json({ ok: true, result });
      }

      if (body.action === "workspace") {
        if (!dispatcher.workspace) {
          return yield* new ThreadToolRequestError({
            status: 503,
            message: "Workspace tools are not ready.",
          });
        }
        if (!body.workspaceTool) {
          return yield* new ThreadToolRequestError({
            status: 400,
            message: "Workspace tool is required.",
          });
        }
        const result = yield* dispatcher
          .workspace({
            callerThreadId: threadId,
            tool: body.workspaceTool,
            arguments: body.workspaceArguments ?? {},
          })
          .pipe(
            Effect.mapError(
              (error) =>
                new ThreadToolRequestError({
                  status: error.message.includes("not found") ? 404 : 400,
                  message: error.message,
                }),
            ),
          );
        return yield* HttpServerResponse.json({ ok: true, result });
      }

      if (body.action === "search_capabilities") {
        return yield* HttpServerResponse.json({
          ok: true,
          result: searchCapabilities(body.query ?? "", capabilityCatalog),
        });
      }

      if (body.action === "read_capability_guide") {
        const capabilityId = body.capabilityId?.trim() ?? "";
        if (capabilityId.length === 0) {
          return yield* new ThreadToolRequestError({
            status: 400,
            message: "Capability ID is required.",
          });
        }
        const result = yield* Effect.try({
          try: () =>
            readCapabilityGuide({
              capabilityId,
              ...(capabilityCatalog ? { catalog: capabilityCatalog } : {}),
              ...(body.section ? { section: body.section as CapabilityGuideSection } : {}),
            }),
          catch: (error) =>
            new ThreadToolRequestError({
              status: 404,
              message: error instanceof Error ? error.message : "Capability was not found.",
            }),
        });
        return yield* HttpServerResponse.json({ ok: true, result });
      }

      if (body.action === "create_thread") {
        return yield* handleCreateThreadAction({ dispatcher, callerThreadId: threadId, body });
      }

      if (body.action === "send_thread_message") {
        if (!dispatcher.sendMessage) {
          return yield* new ThreadToolRequestError({
            status: 503,
            message: "Thread messaging is not ready.",
          });
        }
        const targetThreadId = body.threadId?.trim() ?? "";
        const invocationId = body.invocationId?.trim() ?? "";
        if (!targetThreadId || !invocationId) {
          return yield* new ThreadToolRequestError({
            status: 400,
            message: "threadId and invocationId are required.",
          });
        }
        const result = yield* dispatcher
          .sendMessage({
            callerThreadId: threadId,
            threadId: ThreadId.make(targetThreadId),
            message: body.message ?? "",
            delivery: body.delivery ?? "auto",
            invocationId,
          })
          .pipe(
            Effect.mapError(
              (error) =>
                new ThreadToolRequestError({
                  status: error.message.includes("not found") ? 404 : 400,
                  message: error.message,
                }),
            ),
          );
        return yield* HttpServerResponse.json({ ok: true, result });
      }

      if (
        body.action === "list_pinned" ||
        body.action === "get_status" ||
        body.action === "list_threads" ||
        body.action === "list_available_models"
      ) {
        const readAction = { dispatcher, callerThreadId: threadId, body };
        if (body.action === "list_pinned") {
          return yield* handleListPinnedThreadsAction(readAction);
        }
        if (body.action === "list_available_models") {
          return yield* handleListAvailableModelsAction(readAction);
        }
        if (body.action === "get_status") {
          return yield* handleGetThreadStatusAction(readAction);
        }
        return yield* handleListThreadsAction(readAction);
      }

      if (body.action === "pin" || body.action === "unpin") {
        const targetThreadId = body.threadId?.trim() ?? "";
        if (targetThreadId.length === 0) {
          return yield* new ThreadToolRequestError({
            status: 400,
            message: "Thread ID is required.",
          });
        }
        const result = yield* dispatcher
          .setPinned({
            callerThreadId: threadId,
            threadId: ThreadId.make(targetThreadId),
            pinned: body.action === "pin",
          })
          .pipe(
            Effect.mapError((error) => {
              const message =
                error instanceof Error ? error.message : "Failed to update pinned thread.";
              return new ThreadToolRequestError({
                status: message.includes("not found") ? 404 : 400,
                message,
              });
            }),
          );
        return yield* HttpServerResponse.json({ ok: true, result });
      }

      if (body.action === "set_elevator_summary")
        return yield* handleSetElevatorSummaryAction({
          dispatcher,
          callerThreadId: threadId,
          body,
        });

      if (body.action === "rename") {
        return yield* handleRenameThreadAction({ dispatcher, callerThreadId: threadId, body });
      }

      if (body.action === "move" || body.action === "snooze") {
        return yield* handleOrganizationThreadAction({
          dispatcher,
          callerThreadId: threadId,
          body: { ...body, action: body.action },
        });
      }

      if (body.action === "computer_use") {
        const computerUseRequest = yield* Effect.try({
          try: () => decodeComputerUseToolRequest(body.computerUseAction),
          catch: () =>
            new ThreadToolRequestError({
              status: 400,
              message: "Invalid computer-use action.",
            }),
        });
        const result = yield* dispatchComputerUseToolRequest(
          dispatcher,
          threadId,
          computerUseRequest,
        ).pipe(
          Effect.mapError(
            (error) =>
              new ThreadToolRequestError({
                status: 400,
                message: error instanceof Error ? error.message : "Computer-use action failed.",
              }),
          ),
        );
        return yield* HttpServerResponse.json({ ok: true, result });
      }

      if (body.action === "browser") {
        const browserAction = yield* Effect.try({
          try: () => decodeBrowserAction(body.browserAction),
          catch: () =>
            new ThreadToolRequestError({ status: 400, message: "Invalid browser action." }),
        });
        const result = yield* dispatcher.browser({ threadId, action: browserAction }).pipe(
          Effect.mapError(
            (error) =>
              new ThreadToolRequestError({
                status: 400,
                message: error instanceof Error ? error.message : "Browser action failed.",
              }),
          ),
        );
        return yield* HttpServerResponse.json({ ok: true, result });
      }

      // Only an explicit archive request archives; an unmatched action must never fall through.
      if (body.action !== "archive") {
        return yield* new ThreadToolRequestError({
          status: 400,
          message: `Unsupported thread tool action '${body.action}'.`,
        });
      }
      if (body.threadId === undefined || body.threadId !== authRecord.threadId) {
        return yield* new ThreadToolRequestError({
          status: body.threadId === undefined ? 400 : 401,
          message:
            body.threadId === undefined
              ? "Current thread ID is required."
              : "Unauthorized thread tool request.",
        });
      }
      yield* dispatcher.archive({ threadId }).pipe(
        Effect.mapError(
          (error) =>
            new ThreadToolRequestError({
              status: 400,
              message: error instanceof Error ? error.message : "Failed to archive thread.",
            }),
        ),
      );
      return yield* HttpServerResponse.json({ ok: true, archived: true });
    }).pipe(Effect.ensuring(Effect.sync(() => leave?.())));
  }).pipe(
    Effect.catchTag("ThreadToolRequestError", (error) =>
      HttpServerResponse.json({ ok: false, message: error.message }, { status: error.status }),
    ),
    Effect.catch(() =>
      HttpServerResponse.json(
        { ok: false, message: "Thread tool request failed." },
        { status: 500 },
      ),
    ),
  ),
);
