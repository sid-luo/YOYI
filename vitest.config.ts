import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

const TEST_API_SECRET = "lightscout-test-secret-2026";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          API_SECRET: TEST_API_SECRET,
          ALLOW_TEST_TENANT: "1",
          AUTH_DEFAULT_ROLES: "readable",
          DISPLAY_UNITS: "mmol",
          CUSTOM_TITLE: "YOYI Test",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 15_000,
  },
});
