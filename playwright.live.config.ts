import { defineConfig } from '@playwright/test';

// Runs against the Compose stack (docker compose up --build --wait).
export default defineConfig({
  testDir: './tests/live',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: 'http://127.0.0.1:8084/', trace: 'retain-on-failure' },
});
