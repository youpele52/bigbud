// bigbud-terminal-hooks: owned file, removed by bigbud. Forwards allowlisted OpenCode
// lifecycle facts from bigbud panes to bigbud's native helper and does nothing elsewhere.
import { spawn } from "node:child_process";

const HELPER = __BIGBUD_HELPER__;
const KEYS = [
  "BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET",
  "BIGBUD_TERMINAL_HOOK_TOKEN",
  "BIGBUD_TERMINAL_HOOK_PANE",
  "BIGBUD_TERMINAL_HOOK_LAUNCH",
];
const MAX_PENDING = 32;

export default {
  id: "bigbud-terminal",
  async setup(ctx) {
    if (!KEYS.every((key) => process.env[key])) return;
    const env = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
    const root = process.env.BIGBUD_TERMINAL_HOOK_OPENCODE_SESSION;
    if (!root || !/^ses_[A-Za-z0-9_-]+$/.test(root) || root.length > 128) return;
    let bound = false;
    let pending = 0;
    let lastWorkStatus;
    let tail = Promise.resolve();
    let expired = false;
    let activeChild;
    // One helper at a time keeps busy/idle order; saturation coalesces state, never blocks OpenCode.
    const send = (fact) => {
      if (pending >= MAX_PENDING) return false;
      pending += 1;
      tail = tail.then(() =>
        new Promise((resolve) => {
          if (expired) return resolve();
          try {
            const child = spawn(HELPER, ["--terminal-hook-opencode"], {
              stdio: ["pipe", "ignore", "ignore"],
              env,
            });
            activeChild = child;
            child.once("error", resolve);
            child.once("exit", resolve);
            child.stdin.once("error", () => {});
            child.stdin.end(JSON.stringify(fact));
          } catch {
            resolve();
          }
        }).finally(() => {
          activeChild = undefined;
          pending -= 1;
          if (!expired) reconcile();
        }),
      );
      return true;
    };
    // V1 questions and V2 forms use different request keys. Keep identifiers local;
    // expose only the oldest outstanding kind to the single-request terminal state.
    const waits = new Map();
    // Retain at most one completed turn and the current busy state beyond the FIFO.
    let terminal;
    let needsStart = false;
    let queuedWait;
    let rejected = false;
    const start = () => send({ type: "session.status", sessionID: root, statusType: "busy" });
    const reconcile = () => {
      if (needsStart) {
        if (!start()) return;
        needsStart = false;
      }
      if (terminal) {
        if (!send(terminal)) return;
        terminal = undefined;
        queuedWait = undefined;
        needsStart = lastWorkStatus === "busy";
        if (needsStart && !start()) return;
        needsStart = false;
      }
      const next = waits.values().next().value;
      if (queuedWait === next) return;
      if (queuedWait) {
        const type = rejected ? "question.rejected" : `${queuedWait}.replied`;
        if (!send({ type, sessionID: root })) return;
        queuedWait = undefined;
        rejected = false;
      }
      if (next && send({ type: `${next}.asked`, sessionID: root })) queuedWait = next;
    };
    const finish = (fact) => {
      waits.clear();
      rejected = false;
      lastWorkStatus = fact.statusType;
      terminal = fact;
      reconcile();
    };
    const interaction = (type, props) => {
      if (lastWorkStatus !== "busy") return;
      const [family, action] = type.split(".");
      const opening = action === "asked" || action === "created";
      const id = opening || family === "form" ? props.id : props.requestID;
      if (typeof id !== "string" || !id.trim() || id.length > 128) return;
      const key = `${family}:${id}`;
      const previous = waits.values().next().value;
      if (opening) {
        if (waits.size >= MAX_PENDING || waits.has(key)) return;
        waits.set(key, family === "permission" ? "permission" : "question");
      } else if (!waits.delete(key)) return;
      if (previous !== waits.values().next().value && previous === queuedWait)
        rejected = action === "rejected" || action === "cancelled";
      reconcile();
    };
    const sendStatus = (sessionID, statusType) => {
      if (lastWorkStatus === statusType) return;
      if (statusType === "busy") {
        lastWorkStatus = statusType;
        if (!terminal) needsStart = true;
        reconcile();
      } else if (statusType === "idle") finish({ type: "session.status", sessionID, statusType });
      else send({ type: "session.status", sessionID, statusType });
    };
    const handle = async (event) => {
      const type = event?.type;
      if (
        ![
          "session.status",
          "session.execution.started",
          "session.execution.succeeded",
          "session.execution.failed",
          "session.execution.interrupted",
          "session.error",
          "permission.asked",
          "permission.replied",
          "question.asked",
          "question.replied",
          "question.rejected",
          "form.created",
          "form.replied",
          "form.cancelled",
        ].includes(type)
      )
        return;
      const data = event?.properties ?? event?.data;
      const props = type === "form.created" ? data?.form : data;
      const sessionID = props?.sessionID;
      if (sessionID !== root) return;
      if (!bound) {
        const info = await ctx.session.get(
          { sessionID },
          { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(1000)]) },
        );
        if (controller.signal.aborted || info?.id !== root || info.parentID) return;
        bound = true;
        send({ type: "bind", sessionID });
      }
      if (type === "session.status") sendStatus(sessionID, props.status?.type);
      else if (type === "session.execution.started") sendStatus(sessionID, "busy");
      else if (type === "session.execution.succeeded") sendStatus(sessionID, "idle");
      else if (type === "session.execution.failed") {
        finish({ type: "session.error", sessionID });
      } else if (type === "session.execution.interrupted") {
        finish({ type: "session.error", sessionID, errorName: "MessageAbortedError" });
      } else if (type === "session.error") {
        finish({ type, sessionID, errorName: props.error?.name });
      } else interaction(type, props);
    };
    const controller = new AbortController();
    (async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal }))
          await handle(event);
      } catch {}
    })();
    return async () => {
      controller.abort();
      if (!pending) return;
      let timer;
      try {
        await Promise.race([
          (async () => {
            // A helper exit may append reconciliation work to the old tail.
            let observed;
            do {
              observed = tail;
              await observed;
            } while (observed !== tail);
          })(),
          new Promise((resolve) => {
            timer = setTimeout(() => {
              expired = true;
              activeChild?.kill();
              resolve();
            }, 1000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
  },
};
