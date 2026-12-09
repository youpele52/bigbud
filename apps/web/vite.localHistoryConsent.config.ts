import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const webRoot = fileURLToPath(new URL(".", import.meta.url));
const desktopOutput = fileURLToPath(
  new URL("../desktop/resources/local-history-consent", import.meta.url),
);

export default defineConfig({
  root: webRoot,
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: { tsconfigPaths: true },
  build: {
    outDir: desktopOutput,
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: fileURLToPath(new URL("./local-history-consent.html", import.meta.url)),
    },
  },
});
