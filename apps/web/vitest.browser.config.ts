import { fileURLToPath } from "node:url";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig, mergeConfig } from "vitest/config";

import viteConfig from "./vite.config";
import {
  checkHtmlRenderLinkClick,
  checkHtmlRenderNavigation,
  clickHtmlRenderLinks,
} from "./src/components/chat/messages/HtmlRenderFrame.browser.commands";
import { dragSelectDiffLines } from "./src/components/diff/diffSelection.browser.commands";

const srcPath = fileURLToPath(new URL("./src", import.meta.url));

export default mergeConfig(
  viteConfig,
  defineConfig({
    optimizeDeps: { include: ["@base-ui/react/slider", "@base-ui/react/tabs"] },
    resolve: {
      alias: {
        "~": srcPath,
      },
    },
    test: {
      include: ["src/components/**/*.browser.tsx", "src/routes/**/*.browser.tsx"],
      browser: {
        enabled: true,
        commands: {
          checkHtmlRenderLinkClick,
          checkHtmlRenderNavigation,
          clickHtmlRenderLinks,
          dragSelectDiffLines,
        },
        provider: playwright({
          // Keep native scrollbars hittable for preview-edge track and thumb tests.
          launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] },
        }),
        instances: [{ browser: "chromium" }],
        headless: true,
        // Vitest 5 made text locators exact by default; the suite was written for substring matches.
        locators: { exact: false },
      },
      testTimeout: 30_000,
      hookTimeout: 30_000,
    },
  }),
);
