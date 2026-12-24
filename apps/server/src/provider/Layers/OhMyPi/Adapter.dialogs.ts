import { planArtifactIdentity, type PlanSession } from "./Adapter.planArtifact.ts";
import { formResponse } from "./Adapter.forms.ts";
import { randomUUID } from "node:crypto";
import {
  EventId,
  type ProviderApprovalDecision,
  type ProviderRuntimeEvent,
  type ProviderUserInputAnswers,
} from "@bigbud/contracts";

type Dialog = Extract<ProviderRuntimeEvent, { type: "request.opened" | "user-input.requested" }>;
type Frame = { type: string; [key: string]: unknown };

function answer(
  event: Extract<Dialog, { type: "user-input.requested" }>,
  method: unknown,
  answers: ProviderUserInputAnswers,
) {
  if (method === "form") return formResponse(event.payload.questions, answers);
  const values = event.payload.questions.map((question) => {
    const raw = answers[question.id];
    const entries = (Array.isArray(raw) ? raw : [raw]).filter(
      (item): item is string => typeof item === "string" && !!item.trim(),
    );
    if (!question.multiSelect && entries.length > 1) throw new Error("Expected a single answer.");
    const selectedOptions = entries.filter((item) =>
      question.options.some((choice) => choice.label === item),
    );
    const customInput = entries.filter((item) => !selectedOptions.includes(item)).join("\n");
    return { id: question.id, selectedOptions, ...(customInput ? { customInput } : {}) };
  });
  if (method === "ask") return { answers: values };
  const choice = values[0];
  if (method === "confirm") return { confirmed: choice?.selectedOptions[0] === "Yes" };
  const value =
    choice?.selectedOptions[0] ?? (method === "select" ? undefined : choice?.customInput);
  return value ? { value } : { cancelled: true };
}

export function createDialogs(
  send: (frame: Frame) => void,
  publish: (event: ProviderRuntimeEvent) => void,
  fatal: (reason: string) => void,
  planSession: () => PlanSession | undefined = () => undefined,
) {
  const validating = new Map<string, Frame>();
  const pending = new Map<
    string,
    {
      frame: Frame;
      event: Dialog;
      planIdentity?: string;
      localDecision?: (accepted: boolean) => void;
      timer?: ReturnType<typeof setTimeout>;
    }
  >();
  function resolve(
    id: string,
    decision?: ProviderApprovalDecision,
    answers?: ProviderUserInputAnswers,
    notify = true,
    timedOut = false,
    validated = false,
  ): void | Promise<void> {
    const entry = pending.get(id);
    if (!entry) throw new Error("Stale oh-my-pi request.");
    const { frame, event } = entry;
    if (
      (decision && event.type !== "request.opened") ||
      (answers && event.type !== "user-input.requested")
    )
      throw new Error("Mismatched oh-my-pi request.");
    let response: Record<string, unknown> = { cancelled: true, ...(timedOut ? { timedOut } : {}) };
    if (event.type === "request.opened" && decision) {
      if (decision === "acceptForSession") throw new Error("Session-wide approval is unavailable.");
      if (decision === "accept") {
        // v19.8.9 approvalChoiceLabels includes persistent grants before the one-shot option.
        const once = Array.isArray(frame.options)
          ? frame.options.filter((value) => value === "Approve Once" || value === "Approve")
          : [];
        if (once.length !== 1)
          throw new Error("Unknown oh-my-pi approval choices. Deny this request.");
        response = { value: once[0] };
      }
    } else if (event.type === "user-input.requested" && answers)
      response = answer(event, frame.method, answers);
    if (!validated && entry.planIdentity && response.value === "Approve and execute") {
      return planArtifactIdentity(planSession(), frame.planFilePath).then((identity) => {
        if (pending.get(id) !== entry) throw new Error("Stale oh-my-pi request.");
        if (!identity || identity !== entry.planIdentity) {
          resolve(id);
          throw new Error("The oh-my-pi plan changed. Request a new proposal before approving.");
        }
        return resolve(id, decision, answers, notify, timedOut, true);
      });
    }
    if (notify && !entry.localDecision) send({ type: "extension_ui_response", id, ...response });
    pending.delete(id);
    clearTimeout(entry.timer);
    const base = {
      ...event,
      eventId: EventId.make(randomUUID()),
      createdAt: new Date().toISOString(),
    };
    if (event.type === "request.opened")
      publish({
        ...base,
        type: "request.resolved",
        payload: { requestType: event.payload.requestType, decision: decision ?? "cancel" },
      });
    else publish({ ...base, type: "user-input.resolved", payload: { answers: answers ?? {} } });
    if (notify) entry.localDecision?.(decision === "accept");
  }
  function open(
    frame: Frame,
    events: ProviderRuntimeEvent[],
    localDecision?: (accepted: boolean) => void,
    planIdentity?: string,
  ) {
    if (frame.method === "cancel") {
      if (typeof frame.targetId === "string") validating.delete(frame.targetId);
      if (
        typeof frame.targetId === "string" &&
        pending.has(frame.targetId) &&
        !pending.get(frame.targetId)?.localDecision
      )
        resolve(frame.targetId, undefined, undefined, false);
      return;
    }
    const id = frame.id;
    if (typeof id !== "string" || pending.has(id) || validating.has(id)) return;
    if (frame.planFilePath !== undefined && !planIdentity) {
      if (frame.approval !== true || !events.length) {
        send({ type: "extension_ui_response", id, cancelled: true });
        return;
      }
      validating.set(id, frame);
      void planArtifactIdentity(planSession(), frame.planFilePath)
        .then((identity) => {
          if (validating.get(id) !== frame) return;
          validating.delete(id);
          if (!identity) {
            send({ type: "extension_ui_response", id, cancelled: true });
            return;
          }
          open(frame, events, localDecision, identity);
        })
        .catch(() => fatal("Could not verify the oh-my-pi plan."));
      return;
    }
    const event = events.find(
      (item): item is Dialog =>
        item.type === "request.opened" || item.type === "user-input.requested",
    );
    if (!event) {
      if (["select", "ask", "input", "editor", "confirm", "form"].includes(String(frame.method)))
        send({ type: "extension_ui_response", id, cancelled: true });
      return;
    }
    const timeout = frame.timeout;
    const timer =
      typeof timeout === "number" && timeout > 0
        ? setTimeout(() => {
            try {
              resolve(id, undefined, undefined, true, true);
            } catch {
              fatal("oh-my-pi dialog timeout response failed.");
            }
          }, timeout)
        : undefined;
    timer?.unref();
    pending.set(id, {
      frame,
      event,
      ...(localDecision ? { localDecision } : {}),
      ...(planIdentity ? { planIdentity } : {}),
      ...(timer ? { timer } : {}),
    });
    publish(event);
  }
  return {
    open: (
      frame: Frame,
      events: ProviderRuntimeEvent[],
      localDecision?: (accepted: boolean) => void,
    ) => open(frame, events, localDecision),
    resolve: (
      id: string,
      decision?: ProviderApprovalDecision,
      answers?: ProviderUserInputAnswers,
    ) => resolve(id, decision, answers),
    clear() {
      validating.clear();
      for (const id of pending.keys()) resolve(id, undefined, undefined, false);
    },
  };
}
