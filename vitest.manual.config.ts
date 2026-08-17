import { defineConfig } from "vitest/config";

/**
 * Config for the opt-in manual scripts under tests/manual/**.
 *
 * These hit the real Instagram API with real credentials (read from
 * .env.local) and are never run by `npm test` / the default vitest config —
 * only via `npm run smoke` / `npm run login:test`, invoked deliberately.
 */
export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    include: ["tests/manual/**/*.ts"],
    testTimeout: 60_000
  }
});
