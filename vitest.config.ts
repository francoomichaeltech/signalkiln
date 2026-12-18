import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Mirrors the @/* path alias in apps/web/tsconfig.json.
    alias: { "@": fileURLToPath(new URL("./apps/web/src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["packages/*/src/**/*.test.ts", "apps/web/src/**/*.test.ts"],
  },
});
