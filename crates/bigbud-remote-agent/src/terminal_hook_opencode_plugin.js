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
    // One helper at a time keeps busy/idle order; a flood drops facts, never blocks OpenCode.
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
        }),
      );
      return true;
    };
    const sendStatus = (sessionID, statusType) => {
      if (statusType === "busy" || statusType === "idle") {
        if (lastWorkStatus === statusType) return;
        if (send({ type: "session.status", sessionID, statusType })) lastWorkStatus = statusType;
        return;
      }
      send({ type: "session.status", sessionID, statusType });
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
        ].includes(type)
      )
        return;
      const props = event?.properties ?? event?.data ?? {};
      const sessionID = props.sessionID;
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
        lastWorkStatus = undefined;
        send({ type: "session.error", sessionID });
      } else if (type === "session.execution.interrupted") {
        lastWorkStatus = undefined;
        send({ type: "session.error", sessionID, errorName: "MessageAbortedError" });
      } else if (type === "session.error") {
        lastWorkStatus = undefined;
        send({ type, sessionID, errorName: props.error?.name });
      } else if (type === "permission.asked" || type === "permission.replied")
        send({ type, sessionID });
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
          tail,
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
