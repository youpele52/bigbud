import { createServer } from "node:http";

/** Synthetic OpenAI-compatible responses; no provider credentials or real model. */
export function completionsFixture(
  model: string,
  bodies: string[],
  next: (body: string, n: number) => { name: string; input: unknown } | null | undefined,
  authorization = "Bearer",
) {
  return createServer(async (req, res) => {
    if (
      req.url !== "/v1/chat/completions" ||
      (req.headers.authorization && req.headers.authorization !== authorization)
    ) {
      res.writeHead(403).end();
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    bodies.push(body);
    const n = bodies.length;
    const call = next(body, n);
    if (call === null) return; // Hold the response until the consumer aborts.
    const item = call
      ? {
          tool_calls: [
            {
              index: 0,
              id: `call_${n}`,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.input) },
            },
          ],
        }
      : { content: "done" };
    const finish_reason = call ? "tool_calls" : "stop";
    const base = { id: `msg_${n}`, created: Math.floor(Date.now() / 1000), model };
    if (!JSON.parse(body).stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ...base,
          object: "chat.completion",
          choices: [
            { index: 0, message: { role: "assistant", content: null, ...item }, finish_reason },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        }),
      );
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const delta of [{ role: "assistant", ...item }, {}]) {
      res.write(
        `data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: Object.keys(delta).length ? null : finish_reason }] })}\n\n`,
      );
    }
    res.end("data: [DONE]\n\n");
  });
}
