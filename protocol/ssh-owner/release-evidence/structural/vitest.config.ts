import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "protocol/ssh-owner/release-evidence/structural/check.test.ts",
      "protocol/ssh-owner/release-evidence/structural/testSupport.test.ts",
    ],
  },
});
