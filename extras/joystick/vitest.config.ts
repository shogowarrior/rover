import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    globalSetup: ["test/global-setup.ts"],
    // Every test has a time limit. A regression that leaves a test waiting
    // for good -- an abort that never lands, a run whose end never settles --
    // then fails by name instead of holding up the run, and with it CI and
    // the build hook, neither of which names the test.
    testTimeout: 20000,
  },
});
