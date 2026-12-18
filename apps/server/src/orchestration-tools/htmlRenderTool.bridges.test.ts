import { expect, it } from "vitest";
import { HTML_RENDER_TOOL_DESCRIPTION } from "./htmlRenderTool.shared.ts";
import { renderPiOrchestrationBridgeSource } from "./PiOrchestrationBridge.template.ts";
const config = { host: "127.0.0.1", port: 3773, threadId: "owner", token: "fixture" };
it("registers Pi publication with provider invocation identity", () => {
  const source = renderPiOrchestrationBridgeSource(config);
  expect(source).toContain("name: 'render_html'");
  expect(source).toContain("action: 'render_html', htmlArguments: args, invocationId: toolCallId");
});
it("keeps shared render_html guidance in the Pi bridge", () => {
  expect(HTML_RENDER_TOOL_DESCRIPTION).toContain(
    "Never use render_html to ask the user a question or collect input",
  );
  expect(HTML_RENDER_TOOL_DESCRIPTION).toContain(
    "links to http or https URLs open in the user's browser when clicked",
  );
  expect(HTML_RENDER_TOOL_DESCRIPTION).toContain(
    "set background, text colour and color-scheme together on your outer container",
  );
  expect(HTML_RENDER_TOOL_DESCRIPTION).toContain(
    "Never mix your own text colours with bigbud's background",
  );
  const source = renderPiOrchestrationBridgeSource(config);
  expect(source).toContain(JSON.stringify(HTML_RENDER_TOOL_DESCRIPTION));
});
