import { createServer } from "node:http";
import { BIGBUD_ORCHESTRATION_NAMESPACE } from "../orchestration-tools/codexThreadDynamicTools.specs.ts";
// Only the model is simulated. Derive tool arguments from actual broker results,
// never preissue child IDs or fabricate a successful owner response.
export function loopback(exact = false, review?: (data: string) => Promise<string>) {
  const inputs: string[] = [];
  const results: string[] = [];
  let file = "",
    version = "";
  const server = createServer(async (req, res) => {
    if (req.url !== "/v1/responses" || req.headers.authorization) return res.writeHead(403).end();
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    inputs.push(body);
    const n = inputs.length;
    const output = parsed.input.findLast(
      (i: { type: string }) => i.type === "function_call_output",
    )?.output;
    const data = Array.isArray(output) ? output[0]?.text : output;
    if (data) results.push(data);
    const content = parsed.input
      .filter((item: { role?: string }) => item.role === "user")
      .flatMap((item: { content: { text: string }[] }) => item.content.map((c) => c.text))
      .join("\n");
    const root = /"destinationId":"([a-z0-9-]+)"/iu.exec(content)?.[1];
    if (exact && root) file = root;
    if (!exact && n === 2 && data?.startsWith("{"))
      file = JSON.parse(data).entries?.find(
        (e: { name: string }) => e.name === "editor.ts",
      )?.destinationId;
    if (n === (exact ? 2 : 3) && data?.startsWith("{")) version = JSON.parse(data).version;
    const call = [
      { name: "destination_list", args: { destinationId: root } },
      { name: "destination_read", args: { destinationId: file } },
      {
        name: "destination_propose",
        args: {
          destinationId: file,
          expected: version,
          replacement: "export const fixed: boolean = true;",
        },
      },
      { name: "destination_check", args: { destinationId: file, check: "proposal:typescript" } },
    ][exact ? (n <= 2 ? n : 4) : n - 1];
    const item =
      call && !(review && n > 1)
        ? {
            type: "function_call",
            namespace: BIGBUD_ORCHESTRATION_NAMESPACE,
            name: call.name,
            arguments: JSON.stringify(call.args),
            call_id: `call_${n}`,
            id: `fc_${n}`,
          }
        : {
            type: "message",
            id: `msg_${n}`,
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: review ? await review(data) : "Proposed editor correction.",
              },
            ],
          };
    const response = { id: `resp_${n}`, object: "response", status: "completed", output: [item] };
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of [
      { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response },
    ])
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  });
  return { server, inputs, results };
}
