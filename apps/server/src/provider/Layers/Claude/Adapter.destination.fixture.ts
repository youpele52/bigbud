import { createServer } from "node:http";
export function messagesFixture(
  model: string,
  bodies: string[],
  choose: (body: string, n: number) => { name: string; input: unknown } | undefined,
  hold?: number,
) {
  const server = createServer(async (req, res) => {
    if (
      req.url?.split("?")[0] !== "/v1/messages" ||
      req.headers["x-api-key"] !== "offline-placeholder" ||
      req.headers.authorization
    ) {
      res.writeHead(403).end();
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    bodies.push(body);
    const n = bodies.length;
    if (n === hold) return; // Hold the final model response across session teardown.
    const next = choose(body, n);
    const block = next
      ? { type: "tool_use", id: `toolu_${n}`, name: next.name, input: {} }
      : { type: "text", text: "" };
    const usage = { input_tokens: 4, output_tokens: 1 };
    const message = {
      id: `msg_${n}`,
      type: "message",
      role: "assistant",
      content: [],
      model,
      stop_reason: null,
      stop_sequence: null,
      usage,
    };
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of [
      { type: "message_start", message },
      { type: "content_block_start", index: 0, content_block: block },
      {
        type: "content_block_delta",
        index: 0,
        delta: next
          ? { type: "input_json_delta", partial_json: JSON.stringify(next.input) }
          : { type: "text_delta", text: "done" },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: next ? "tool_use" : "end_turn", stop_sequence: null },
        usage,
      },
      { type: "message_stop" },
    ])
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  });
  return server;
}
