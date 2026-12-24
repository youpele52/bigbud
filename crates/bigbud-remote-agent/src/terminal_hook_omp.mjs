import { spawnSync } from "node:child_process";

// Synchronous, deadline-bound callbacks preserve order even on shutdown. Only fixed facts
// cross the process boundary, never OMP messages, tool data, or session identifiers.
export function callbackSender() {
  const helper = process.env.BIGBUD_TERMINAL_HOOK_OMP_HELPER;
  if (!helper) return;
  return (input) => {
    try {
      spawnSync(helper, ["--terminal-hook-omp"], {
        input,
        stdio: ["pipe", "ignore", "ignore"],
        timeout: 500,
        killSignal: "SIGKILL",
        windowsHide: true,
      });
    } catch {
      // Observation must never interfere with a turn.
    }
  };
}

let exitRegistered = false;

export default function register(omp) {
  const send = callbackSender();
  if (!send) return;
  // OMP 19.8 emits reasonless session_shutdown even when replacing a session.
  if (!exitRegistered) {
    process.once("exit", () => send("exit"));
    exitRegistered = true;
  }
  let working = false;
  const pending = new Map();
  let visible;
  let restoreDialog;
  const sync = () => {
    const next = pending.values().next().value?.kind;
    if (next === visible) return;
    if (visible) send(`${visible}-closed`);
    visible = next;
    if (visible) send(visible);
  };
  const wait = (id, kind, signal) => {
    if (!working || signal?.aborted || pending.has(id) || pending.size >= 64) return;
    const close = () => {
      if (pending.get(id)?.close !== close) return;
      signal?.removeEventListener("abort", close);
      pending.delete(id);
      sync();
    };
    pending.set(id, { kind, signal, close });
    signal?.addEventListener("abort", close, { once: true });
    sync();
    return close;
  };
  const reset = () => {
    working = false;
    for (const { signal, close } of pending.values()) signal?.removeEventListener("abort", close);
    pending.clear();
    visible = undefined;
  };
  const observe = (ctx) => {
    if (restoreDialog || !ctx?.hasUI || ctx.agent?.kind === "sub") return;
    restoreDialog = observeForms(ctx.ui, (signal) => wait(Symbol(), "question", signal));
  };
  omp.on("tool_approval_requested", (event, ctx) => {
    // `answerable` controls whether extensions can decide, not whether the user is asked.
    if (
      ctx?.hasUI &&
      ctx.agent?.kind !== "sub" &&
      typeof event.approvalId === "string" &&
      event.approvalId
    ) {
      wait(event.approvalId, "approval", event.signal);
    }
  });
  omp.on("tool_approval_resolved", (event) => {
    pending.get(event.approvalId)?.close();
  });
  const shutdown = () => {
    if (working) send("interrupted");
    reset();
    restoreDialog?.();
    restoreDialog = undefined;
  };
  omp.on("session_start", (_, ctx) => {
    shutdown();
    observe(ctx);
    send("start");
  });
  omp.on("agent_start", (_, ctx) => {
    observe(ctx);
    if (!working) send("working");
    working = true;
  });
  omp.on("agent_end", (event) => {
    // OMP also emits agent_end for pauses between segments of the same turn.
    if (!working || event.willContinue || event.awaitingAsyncWork || event.isTerminal === false)
      return;
    reset();
    const last = event.messages?.findLast((message) => message.role === "assistant");
    switch (last?.stopReason) {
      case "stop":
      case "length":
        send("finished");
        break;
      case "error":
        send("failed");
        break;
      default:
        send("interrupted");
    }
  });
  omp.on("session_shutdown", shutdown);
}

// OMP 19.8 validates ask forms before calling the shared UI's formDialog. There is no
// question event. Observe the actual dialog promise, not tool execution or its payload.
// Extensions can inherit the UI from an owned-widget facade over the tool UI proxy.
function observeForms(ui, opened) {
  try {
    const target = Object.hasOwn(ui, "formDialog") ? ui : Object.getPrototypeOf(ui);
    if (!target || target === Object.prototype) return;
    const descriptor = Object.getOwnPropertyDescriptor(target, "formDialog");
    if (!descriptor?.writable || typeof descriptor.value !== "function") return;
    const original = descriptor.value;
    let observing = true;
    function formDialog(...args) {
      const result = Reflect.apply(original, this, args);
      if (result && typeof result.then === "function") {
        let settled = false;
        let close;
        const done = () => {
          settled = true;
          close?.();
        };
        result.then(done, done);
        const signal = args[1]?.signal;
        queueMicrotask(() => {
          if (observing && !settled) close = opened(signal);
        });
      }
      return result;
    }
    Object.defineProperty(target, "formDialog", { ...descriptor, value: formDialog });
    return () => {
      observing = false;
      if (Object.getOwnPropertyDescriptor(target, "formDialog")?.value === formDialog) {
        Reflect.defineProperty(target, "formDialog", descriptor);
      }
    };
  } catch {
    // An unsupported or read-only UI cannot provide verified question notifications.
  }
}
