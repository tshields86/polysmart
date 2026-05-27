import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Scaffold has no tests yet; real suites land in later steps.
    passWithNoTests: true,
  },
  resolve: {
    alias: {
      "@": __dirname,
    },
  },
});
