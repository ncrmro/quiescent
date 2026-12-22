import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/{git,server,editor,wiki}/test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reportsDirectory: "coverage/vitest",
      reporter: ["text", "json-summary"],
      include: ["packages/{git,server,editor,wiki}/src/**/*.ts"],
      exclude: ["**/*.d.ts", "**/test/**"],
    },
  },
});
