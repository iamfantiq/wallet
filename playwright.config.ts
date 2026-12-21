import { defineConfig } from '@playwright/test';
import { BASE, E2E_ENV, OFF_PORT } from './tests/e2e/env';

// The tests prepare data with the module's own code, so they need the same configuration as the server.
Object.assign(process.env, E2E_ENV);

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  workers: 3,
  timeout: 45_000,
  reporter: [['list']],
  use: { actionTimeout: 8000, baseURL: BASE, locale: 'lv-LV', timezoneId: 'Europe/London', trace: 'retain-on-failure' },
  webServer: [
    {
      command: 'npx tsx tests/e2e/serve.ts',
      url: `${BASE}/lv/login`,
      timeout: 60_000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 3000 },
    },
    {
      command: 'npx tsx tests/e2e/serve.ts off',
      port: OFF_PORT,
      timeout: 60_000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 3000 },
    },
  ],
});
