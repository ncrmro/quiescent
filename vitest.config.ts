import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/{git,server,editor,wiki}/test/**/*.test.ts"],
  },
});
