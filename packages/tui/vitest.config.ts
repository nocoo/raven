import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    allowOnly: false,
    passWithNoTests: false,
    environment: "node",
    globals: true,
    maxWorkers: 2,
    include: ["test/**/*.test.{ts,tsx}"],
    server: {
      deps: {
        external: [/^bun(:|$)/],
      },
    },
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/view/**", "src/index.ts", "src/cli.ts", "src/model/types.ts"],
      thresholds: {
        statements: 90,
        lines: 90,
        functions: 90,
        branches: 85,
      },
    },
  },
});
