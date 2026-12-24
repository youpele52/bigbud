import { randomUUID } from "node:crypto";
import { TurnId, type ProviderRuntimeEvent, type ProviderSendTurnInput } from "@bigbud/contracts";
import {
  ohMyPiCommand,
  supportsBuiltin,
  isInfoCommand,
  infoOutput,
  mcpOutput,
} from "./Adapter.commands.ts";
import { isRecord } from "../Pi/Adapter.utils.ts";
import { prepareManagedAttachmentContext } from "../../../attachments/providerAttachments.managed.ts";
import { ProviderAdapterRequestError } from "../../Errors.ts";
import { configure, getState, record, type Request, type State } from "./Adapter.session.ts";

export type Emit = <T extends ProviderRuntimeEvent["type"]>(
  type: T,
  payload: Extract<ProviderRuntimeEvent, { type: T }>["payload"],
  turnId?: TurnId,
) => void;
type Outcome = { state: "completed" | "failed" | "interrupted"; errorMessage?: string };
interface Active {
  id: TurnId;
  builtin?: { command: string; phase: "approval" | "preflight" | "dispatch"; output?: unknown };
  admitted: boolean;
  aborted: boolean;
  result?: Outcome;
  settled: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

export function turnController(deps: {
  request: Request;
  emit: Emit;
  attachmentsDir: string;
  initial: State;
  fatal: (reason: string) => void;
  isLive: () => boolean;
  confirmMcp: (command: string, turnId: TurnId, decide: (accepted: boolean) => void) => void;
}) {
  const { request, emit } = deps;
  let active: Active | undefined;
  let preparing = false;
  let cancelled = false;
  let state = deps.initial;

  function finish(turn: Active, result: Outcome, ready = true) {
    if (active !== turn) return;
    clearTimeout(turn.timer);
    active = undefined;
    emit("turn.completed", result, turn.id);
    if (ready) emit("session.state.changed", { state: "ready", reason: "session_settled" });
  }

  function reconcile(turn: Active) {
    if (active !== turn || !turn.admitted) return;
    if (turn.result && turn.settled) return finish(turn, turn.result);
    if (turn.timer) return;
    turn.timer = setTimeout(
      async () => {
        if (active !== turn) return;
        try {
          const snapshot = record(await request({ type: "get_state" }));
          if (active !== turn) return;
          if (snapshot.sessionId !== state.sessionId) throw new Error("Session identity changed.");
          if (snapshot.isSettled === true) {
            finish(
              turn,
              turn.result ??
                (turn.aborted
                  ? { state: "interrupted" }
                  : {
                      state: "failed",
                      errorMessage: "oh-my-pi settled without reporting a prompt outcome.",
                    }),
            );
          } else {
            delete turn.timer;
            reconcile(turn);
          }
        } catch {
          if (active === turn) deps.fatal("Unable to reconcile oh-my-pi session state.");
        }
      },
      turn.result ? 2000 : 15000,
    );
    turn.timer.unref();
  }

  function frame(event: Record<string, unknown>) {
    const turn = active;
    if (!turn) return;
    if (turn.builtin) {
      if (
        turn.builtin.phase === "dispatch" &&
        event.type === "command_output" &&
        (event.id === undefined || event.id === turn.id)
      ) {
        // One builtin emits exactly one result. Multiple results are ambiguous.
        turn.builtin.output = turn.builtin.output === undefined ? event.text : null;
      }
      return;
    }
    if (event.type === "prompt_result" && event.id === turn.id && !turn.result) {
      turn.result =
        event.status === "aborted"
          ? { state: "interrupted" }
          : event.status === "completed"
            ? { state: "completed" }
            : {
                state: "failed",
                errorMessage:
                  isRecord(event.error) &&
                  typeof event.error.message === "string" &&
                  event.error.message.trim()
                    ? event.error.message
                    : "oh-my-pi prompt failed.",
              };
      turn.settled ||= event.sessionSettled === true;
    } else if (event.type === "session_settled" && turn.result) turn.settled = true;
    else return;
    clearTimeout(turn.timer);
    delete turn.timer;
    reconcile(turn);
  }

  async function runBuiltin(turn: Active, accepted: boolean) {
    const builtin = turn.builtin;
    if (!builtin || active !== turn || !deps.isLive()) return;
    if (!accepted) return finish(turn, { state: "interrupted" });
    builtin.phase = "preflight";
    try {
      const commands = await request({ type: "get_available_commands" });
      if (active !== turn || turn.aborted || !deps.isLive()) return;
      if (!supportsBuiltin(commands, builtin.command)) {
        if (builtin.command !== "/help") throw new Error("Unavailable command");
        emit(
          "item.completed",
          {
            itemType: "assistant_message",
            title: "oh-my-pi commands",
            status: "completed",
            detail: "Commands: /context, /usage, /session, /todo, /compact, /plan and /mcp list.",
          },
          turn.id,
        );
        finish(turn, { state: "completed" });
        return;
      }
      builtin.phase = "dispatch";
      const response = await request({ type: "prompt", id: turn.id, message: builtin.command });
      if (active !== turn) return;
      if (!isRecord(response) || response.agentInvoked !== false) {
        deps.fatal("Unexpected oh-my-pi command dispatch. Check configuration before retrying.");
        return;
      }
      const info = isInfoCommand(builtin.command);
      const detail = info
        ? infoOutput(builtin.command, builtin.output)
        : mcpOutput(builtin.command, builtin.output);
      if (!detail) throw new Error("Unverified command output");
      emit(
        "item.completed",
        {
          itemType: "assistant_message",
          title: info ? "oh-my-pi command" : "MCP configuration",
          status: "completed",
          detail,
        },
        turn.id,
      );
      finish(turn, { state: "completed" });
    } catch {
      if (active !== turn) return;
      if (builtin.phase === "dispatch") {
        deps.fatal("Unconfirmed oh-my-pi command dispatch. Check configuration before retrying.");
        return;
      }
      finish(turn, {
        state: "failed",
        errorMessage: "Could not verify the oh-my-pi command. Check configuration before retrying.",
      });
    }
  }

  async function send(input: ProviderSendTurnInput) {
    if (active || preparing) throw new Error("oh-my-pi session is busy.");
    const message = input.input?.trim() ?? "";
    const attachments = input.attachments ?? [];
    if (!message && !attachments.length) throw new Error("Missing prompt or image.");
    const command = ohMyPiCommand(message);
    if (message.startsWith("/") && !command)
      throw new Error("Unsupported oh-my-pi slash command. Use the thread controls instead.");
    if (command && (command.startsWith("/mcp ") || isInfoCommand(command)) && attachments.length)
      throw new Error("Native commands cannot include attachments.");
    if (attachments.some((a) => a.type !== "image"))
      throw new Error("oh-my-pi only accepts images.");
    preparing = true;
    cancelled = false;
    try {
      const prepared = await prepareManagedAttachmentContext(
        input.input ?? "",
        attachments,
        deps.attachmentsDir,
      );
      if (
        prepared.attachments.reduce((n, a) => n + 4 * Math.ceil(a.bytes.length / 3), 0) >
        32 * 1024 * 1024
      )
        throw new Error("oh-my-pi image payload exceeds 32 MiB.");
      const images = prepared.attachments.map(({ attachment, bytes }) => ({
        type: "image",
        mimeType: attachment.mimeType,
        data: bytes.toString("base64"),
      }));
      const mode = input.providerModeSelection?.mode?.option;
      const plan =
        mode !== undefined
          ? mode === "plan"
          : input.interactionMode === undefined
            ? undefined
            : input.interactionMode === "plan";
      const current = await getState(request);
      if (current.sessionId !== state.sessionId || current.sessionFile !== state.sessionFile)
        throw new Error("oh-my-pi session changed.");
      state = await configure(request, current, input.modelSelection, plan, state);
      if (images.length && !state.images)
        throw new Error("This oh-my-pi model does not accept images.");
      if (!deps.isLive() || cancelled) throw new Error("oh-my-pi send cancelled before dispatch.");
      const turn: Active = {
        id: TurnId.make(`omp-${randomUUID()}`),
        admitted: false,
        aborted: false,
        settled: false,
      };
      active = turn;
      emit("session.state.changed", { state: "running", reason: "prompt" });
      emit(
        "turn.started",
        {
          model: state.model,
          ...(typeof state.thinkingLevel === "string" ? { effort: state.thinkingLevel } : {}),
        },
        turn.id,
      );
      if (command && (command.startsWith("/mcp ") || isInfoCommand(command))) {
        turn.builtin = {
          command,
          phase: command === "/mcp list" || isInfoCommand(command) ? "preflight" : "approval",
        };
        if (turn.builtin.phase === "approval")
          deps.confirmMcp(command, turn.id, (accepted) => {
            void runBuiltin(turn, accepted);
          });
        else void runBuiltin(turn, true);
        return turn.id;
      }
      try {
        const response = await request({
          type: "prompt",
          id: turn.id,
          message: prepared.text,
          ...(images.length ? { images } : {}),
        });
        if (!deps.isLive()) throw new Error("oh-my-pi exited during admission.");
        turn.admitted = true;
        if (isRecord(response) && response.agentInvoked === false)
          finish(turn, { state: "completed" });
        else reconcile(turn);
        return turn.id;
      } catch (cause) {
        const detail = cause instanceof Error ? cause.message : "oh-my-pi prompt admission failed.";
        if (active === turn) deps.fatal(detail);
        throw new ProviderAdapterRequestError({
          provider: "ohMyPi",
          method: "prompt",
          detail,
          cause,
          failureClass: "unsafe-to-replay",
        });
      }
    } finally {
      preparing = false;
    }
  }

  return {
    send,
    frame,
    get state() {
      return state;
    },
    get id() {
      return active?.id;
    },
    close(reason?: string) {
      cancelled = true;
      if (active)
        finish(
          active,
          reason ? { state: "failed", errorMessage: reason } : { state: "interrupted" },
          false,
        );
    },
    async interrupt(id?: TurnId) {
      if (id && id !== active?.id) throw new Error("Stale oh-my-pi turn.");
      if (!active) {
        if (preparing) cancelled = true;
        return;
      }
      if (active.builtin) {
        if (active.builtin.phase !== "dispatch") finish(active, { state: "interrupted" });
        else deps.fatal("Native command interrupted. Check configuration before retrying.");
        return;
      }
      active.aborted = true;
      await request({ type: "abort" });
    },
    async steer(message: string, id?: TurnId) {
      if (
        !active ||
        active.builtin ||
        active.result ||
        (id && id !== active.id) ||
        !message.trim() ||
        message.trimStart().startsWith("/")
      )
        throw new Error("Cannot steer this oh-my-pi turn.");
      await request({ type: "steer", message });
    },
  };
}
