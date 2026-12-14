import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    env: {
      // Fixed test key: 32 bytes, base64.
      KOINE_MASTER_KEY: 'dGVzdC1rZXktMzItYnl0ZXMtbG9uZy1mb3Ita29pbmU=',
      DATABASE_URL: 'postgres://unused:unused@127.0.0.1:5432/unused',
      SANDBOX_RUNNER_TOKEN: 'test-runner-token-for-vitest-only',
    },
  },
});
