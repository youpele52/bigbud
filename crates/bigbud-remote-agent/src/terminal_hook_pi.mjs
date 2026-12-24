import { callbackSender } from "./omp.mjs";

export default function register(pi) {
  const send = callbackSender();
  if (send) registerPi(pi, send);
}

// Pi 1.10: agent_end can precede retries and queued continuations. Only settlement
// commits the last native outcome. The launch adapter supplies the bounded fact sender.
function registerPi(pi, send) {
  let working = false;
  let outcome;
  let prompts = 0;
  const reset = () => {
    working = false;
    outcome = undefined;
    prompts = 0;
  };
  pi.on("session_start", (_, ctx) => {
    if (working) send("interrupted");
    reset();
    if (ctx.mode === "tui") send("start");
  });
  pi.on("agent_start", (_, ctx) => {
    if (ctx.mode !== "tui") return;
    outcome = undefined;
    if (!working) send("working");
    working = true;
  });
  pi.on("agent_before_settle", (event) => {
    if (working) outcome = event.outcome;
  });
  pi.on("agent_settled", (event) => {
    if (!working) return;
    const result = outcome;
    reset();
    if (event.aborted === true || result === "aborted") send("interrupted");
    else if (event.aborted === false && result === "completed") send("finished");
    else if (result === "error") send("failed");
    else send("interrupted"); // Unknown outcome: clear attention without a success or error toast.
  });
  // Blocking extension UI is explicit, but a confirm is not necessarily an approval.
  pi.on("ui_prompt_start", (event) => {
    if (working && event.reason === "ui_prompt" && prompts++ === 0) send("question");
  });
  pi.on("ui_prompt_end", (event) => {
    if (working && event.reason === "ui_prompt" && prompts > 0 && --prompts === 0) {
      send("question-closed");
    }
  });
  pi.on("session_shutdown", (event, ctx) => {
    if (working) send("interrupted");
    reset();
    if (ctx.mode === "tui" && event.reason === "quit") send("exit");
  });
}
