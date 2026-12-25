import { defineConfig } from "vitest/config";

// The Convex side only. src/ is tested by `pnpm test` with node:test.
export default defineConfig({
  test: { environment: "edge-runtime", include: ["convex/**/*.test.ts"] },
});
