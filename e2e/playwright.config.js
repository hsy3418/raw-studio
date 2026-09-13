import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const externalServer = process.env.RAW_STUDIO_URL;

export default defineConfig({
  webServer: externalServer ? undefined : {
    command: `${JSON.stringify(root + '.venv/bin/python')} -m uvicorn raw_studio.app:app --host 127.0.0.1 --port 8000`,
    cwd: root,
    url: 'http://127.0.0.1:8000/api/health',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: { RAW_STUDIO_DATA_DIR: root + '.local-data/browser-tests' },
  },
  testDir: '.',
  testMatch: '*.spec.js',
  timeout: 60_000,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: process.env.RAW_STUDIO_URL || 'http://127.0.0.1:8000',
    viewport: { width: 1440, height: 1000 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
