// Run with: node apps/mobile-web/tests/browser/shell.mjs
// Direct mobile route, router-owned sheet history, and mounted conversation smoke check.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "../../../web/node_modules/playwright/index.mjs";
import { session, snapshot, thread } from "./recovery.fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const server = await createServer({
  root,
  configFile: `${root}vite.config.ts`,
  server: { host: "127.0.0.1", port: 15744, strictPort: true, hmr: false },
});
await server.listen();
const { hostAccessDescriptors, hostAccessConfig } = await server.ssrLoadModule(
  "/src/test-fixtures/MobileHostAccess.data.ts",
);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error") errors.push(`console.error: ${message.text()}`);
});

function sendExit(ws, request, value) {
  ws.send(
    JSON.stringify({ _tag: "Exit", requestId: request.id, exit: { _tag: "Success", value } }),
  );
}

const pending = {
  ...thread,
  archivedAt: null,
  id: "pending-thread",
  title: "Awaiting decision",
  activities: [
    {
      id: "approval-event",
      kind: "approval.requested",
      tone: "approval",
      summary: "Review command",
      createdAt: thread.createdAt,
      turnId: null,
      payload: { requestId: "private-request", requestKind: "command", detail: "check fixture" },
    },
  ],
};
let replaceApproval = false;
const unexpectedRequests = [];
await page.route("**/api/mobile/handshake", (route) =>
  route.fulfill({ json: hostAccessDescriptors.A }),
);
await page.routeWebSocket("**/mobile-ws?*", (ws) => {
  ws.onMessage((message) => {
    const request = JSON.parse(String(message));
    if (request._tag !== "Request") return;
    if (request.tag === "subscribeServerConfig") {
      ws.send(
        JSON.stringify({
          _tag: "Chunk",
          requestId: request.id,
          values: [{ version: 1, type: "snapshot", config: hostAccessConfig }],
        }),
      );
    } else if (request.tag === "mobile.recovery.getBaseline") {
      sendExit(ws, request, {
        version: 1,
        recoveryAttemptId: request.payload.recoveryAttemptId,
        serverEpoch: "shell-epoch",
        snapshotSequence: 0,
        snapshot: { ...snapshot, threads: [...snapshot.threads, { ...pending, messages: [] }] },
        selectedThread:
          request.payload.selectedThreadId === pending.id
            ? {
                status: "present",
                thread: replaceApproval
                  ? {
                      ...pending,
                      activities: pending.activities.map((a) => ({
                        ...a,
                        payload: { ...a.payload, requestId: "replacement" },
                      })),
                    }
                  : pending,
              }
            : request.payload.selectedThreadId
              ? request.payload.selectedThreadId === thread.id
                ? { status: "present", thread }
                : { status: "missing" }
              : null,
      });
    } else if (request.tag === "mobile.recovery.subscribe") {
      ws.send(
        JSON.stringify({
          _tag: "Chunk",
          requestId: request.id,
          values: [
            {
              version: 1,
              route: "direct-unmanaged",
              serverEpoch: "shell-epoch",
              recoveryAttemptId: request.payload.recoveryAttemptId,
              type: "caught-up",
              throughSequence: 0,
            },
          ],
        }),
      );
    } else if (/approval|respond/i.test(request.tag)) unexpectedRequests.push(request.tag);
  });
});

await page.addInitScript(
  (value) => localStorage.setItem("bigbud:mobile-web:session:v1", JSON.stringify(value)),
  {
    ...session,
    backendBaseUrl: "http://127.0.0.1:15744",
    websocketUrl: "ws://127.0.0.1:15744/mobile-ws",
  },
);

try {
  await page.goto("http://127.0.0.1:15744/mobile/thread/thread-recovery");
  const textarea = page.locator("textarea");
  await textarea.waitFor({ timeout: 60_000 });
  assert.equal(await page.evaluate(() => location.pathname), "/mobile/thread/thread-recovery");
  await textarea.fill("draft remains mounted");

  const openChats = page.getByRole("button", { name: /Open Chats/ });
  const transcript = page.locator('[data-mobile-transcript="true"]');
  const composer = page.locator('[data-mobile-composer="true"]');
  const providerIcon = page.locator('[data-mobile-conversation-provider-icon="true"]');
  await providerIcon.waitFor();
  assert.equal(await providerIcon.locator("svg").count(), 1);
  assert.equal(
    await openChats.evaluate((element) =>
      Array.from(element.querySelectorAll("*")).some(
        (child) => typeof child.className === "string" && child.className.includes("size-1.5"),
      ),
    ),
    false,
  );
  assert.equal(await composer.evaluate((element) => getComputedStyle(element).position), "static");
  assert.equal(await transcript.evaluate((element) => getComputedStyle(element).minHeight), "0px");
  await page.setViewportSize({ width: 390, height: 520 });
  await textarea.scrollIntoViewIfNeeded();
  const textareaBox = await textarea.boundingBox();
  assert.ok(textareaBox && textareaBox.y + textareaBox.height <= 520);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.match((await openChats.getAttribute("aria-label")) ?? "", /Connection current/);
  assert.equal(await openChats.locator("[data-mobile-needs-you]").count(), 0, "unverified session");
  await openChats.click();
  await page.getByRole("dialog").waitFor();
  assert.equal(
    await page.getByRole("dialog").evaluate((element) => element.contains(document.activeElement)),
    true,
  );
  assert.equal(
    await page.getByText("Cached conversation survives suspension", { exact: true }).count(),
    1,
  );
  assert.equal(await textarea.inputValue(), "draft remains mounted");

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("heading", { name: "Settings", exact: true }).waitFor();
  const themeSelect = page.getByRole("combobox", { name: "Theme", exact: true });
  assert.equal(await themeSelect.getAttribute("data-slot"), "select-trigger");
  await themeSelect.click();
  const darkTheme = page.getByRole("option", { name: "Dark", exact: true });
  await darkTheme.waitFor();
  assert.equal(await darkTheme.getAttribute("data-slot"), "select-item");
  await darkTheme.click();
  assert.equal(await themeSelect.textContent(), "Dark");
  assert.equal(await page.evaluate(() => localStorage.getItem("bigbud:theme")), "dark");
  assert.equal(
    await page.locator("html").evaluate((element) => element.classList.contains("dark")),
    true,
  );
  assert.equal(await textarea.inputValue(), "draft remains mounted");

  await themeSelect.click();
  await page.getByRole("option", { name: "System", exact: true }).click();
  assert.equal(await page.evaluate(() => localStorage.getItem("bigbud:theme")), "system");

  await page.getByRole("button", { name: "Back to Chats", exact: true }).click();
  await page.getByRole("heading", { name: "Chats", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelector('[role="dialog"]') === null);
  assert.equal(await openChats.evaluate((element) => document.activeElement === element), true);
  assert.equal(await textarea.inputValue(), "draft remains mounted");

  await openChats.click();
  await page.getByRole("dialog").waitFor();
  await page.goBack();
  await page.waitForFunction(() => document.querySelector('[role="dialog"]') === null);
  assert.equal(await page.evaluate(() => location.pathname), "/mobile/thread/thread-recovery");
  await page.goForward();
  await page.getByRole("dialog").waitFor();
  assert.equal(await page.getByRole("heading", { name: "Chats", exact: true }).count(), 1);

  for (const entryPoint of ["header", "launch"]) {
    await page.goto("http://127.0.0.1:15744/mobile");
    const newChat = page.getByRole("button", { name: "New chat", exact: true });
    await newChat.nth(1).waitFor();
    await newChat.nth(entryPoint === "header" ? 0 : 1).click();
    await page.waitForURL(/\/mobile\/thread\//);
    await page.locator("textarea").waitFor();
    assert.equal(await page.getByText("Something went wrong!", { exact: true }).count(), 0);
    assert.deepEqual(errors, [], `${entryPoint} New chat must open without errors`);
  }
  const origin = "https://host-a.invalid";
  // Vite still injects its dev client. Keep its socket local to this synthetic HTTPS origin.
  await page.routeWebSocket("wss://host-a.invalid/?*", (socket) =>
    socket.send(JSON.stringify({ type: "connected" })),
  );
  await page.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/mobile/handshake") return route.fallback();
    const response = await fetch(`http://127.0.0.1:15744${url.pathname}${url.search}`);
    await route.fulfill({
      status: response.status,
      contentType: response.headers.get("content-type") ?? "text/plain",
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  const { authority, installationFingerprint } = hostAccessDescriptors.A;
  await page.addInitScript(
    ({ origin, authority, installationFingerprint, session }) => {
      if (location.origin !== origin) return;
      localStorage.setItem(
        "bigbud:mobile-web:hosts:v2",
        JSON.stringify({
          version: 2,
          selectedAuthorityId: authority.authorityId,
          legacySelected: false,
          entries: [
            {
              backendOrigin: origin,
              pin: { authority, installationFingerprint },
              session: {
                backendBaseUrl: origin,
                sessionId: session.sessionId,
                sessionToken: session.sessionToken,
                scope: session.scope,
                expiresAt: session.expiresAt,
              },
            },
          ],
        }),
      );
    },
    { origin, authority, installationFingerprint, session },
  );
  for (const stale of [false, true]) {
    replaceApproval = stale;
    await page.goto(`${origin}/mobile/thread/thread-recovery`);
    await page.locator("textarea").waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: /Open Chats.*Needs you/ }).waitFor({ timeout: 4000 });
    await openChats.locator("[data-mobile-needs-you]").waitFor({ timeout: 4000 });
    assert.equal(await page.getByRole("dialog").count(), 0);
    await openChats.click();
    await page
      .getByRole("button", { name: /Awaiting decision.*Review approval/ })
      .click({ timeout: 8000 });
    await page.waitForURL("**/mobile/thread/pending-thread");
    const approve = page.getByRole("button", { name: "Approve", exact: true });
    if (stale) {
      await page.getByText(/This request is no longer available/).waitFor({ timeout: 8000 });
      assert.equal(await approve.count(), 0);
    } else await approve.waitFor({ timeout: 8000 });
    assert.equal(page.url().includes("private-request"), false);
    assert.deepEqual(unexpectedRequests, []);
  }
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({ mountedConversationPreserved: true, overlayBackDismissed: true, errors }),
  );
} catch (error) {
  console.error(errors, await page.locator("body").innerText());
  throw error;
} finally {
  await browser.close();
  await server.close();
}
