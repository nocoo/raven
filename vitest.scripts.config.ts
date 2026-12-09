import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "scripts",
    allowOnly: false,
    passWithNoTests: false,
    include: ["scripts/**/__tests__/**/*.test.ts"],
    exclude: ["node_modules/**"],
    server: { deps: { external: [/^bun(:|$)/] } },
  },
});
