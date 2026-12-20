// Offline Bun child: only the lifecycle subscription, authenticated by the private fd3 envelope.
import { readSync, writeSync } from "node:fs";

const buffer = Buffer.alloc(4096);
let length = 0;
while (!buffer.subarray(0, length).includes(10)) {
  const count = readSync(3, buffer, length, buffer.length - length);
  if (!count) throw new Error("Missing bootstrap line");
  length += count;
}
const bootstrap = buffer.toString("utf8", 0, length);
const { mode, host, port, authToken, t3Home } = JSON.parse(bootstrap);
if (mode !== "desktop" || host !== "127.0.0.1" || !authToken || t3Home !== process.cwd()) {
  throw new Error("Invalid private bootstrap");
}
const projectName = process.argv[2];
Bun.serve({
  hostname: host,
  port,
  fetch(request, server) {
    const url = new URL(request.url);
    if (
      url.pathname === "/ws" &&
      url.searchParams.get("token") === authToken &&
      server.upgrade(request)
    )
      return;
    return new Response(null, { status: 403 });
  },
  websocket: {
    message(socket, message) {
      const frame = JSON.parse(message);
      if (frame._tag === "Request" && frame.tag === "server.ping") {
        socket.send(
          JSON.stringify({
            _tag: "Exit",
            requestId: frame.id,
            exit: { _tag: "Success", value: { serverTime: projectName } },
          }),
        );
      }
      if (frame._tag === "Request" && frame.tag === "subscribeServerLifecycle") {
        socket.send(
          JSON.stringify({
            _tag: "Chunk",
            requestId: frame.id,
            values: [
              {
                version: 1,
                type: "welcome",
                sequence: 1,
                payload: { cwd: t3Home, projectName },
              },
            ],
          }),
        );
      }
    },
  },
});
writeSync(4, '{"status":"ready"}\n');
setTimeout(() => process.exit(1), 25000);
