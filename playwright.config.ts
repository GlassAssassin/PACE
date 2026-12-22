import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

// End-to-end tests run the real server on its own port with a throwaway data folder.
// They switch the app to Demo mode, so no test ever calls Claude Code (spec/14 §14.1).
// Set PACE_E2E_PORT to run a second copy of the suite at the same time (another checkout, say).
const PORT = Number(process.env.PACE_E2E_PORT ?? 5399);
// The code sandbox is a second origin, so it needs a port of its own: ten above the app's unless PACE_E2E_SANDBOX_PORT says otherwise.
const SANDBOX_PORT = Number(process.env.PACE_E2E_SANDBOX_PORT ?? PORT + 10);
process.env.PACE_E2E_SANDBOX_PORT = String(SANDBOX_PORT);
const home = process.env.PACE_E2E_HOME ?? mkdtempSync(join(tmpdir(), 'pace-e2e-'));
process.env.PACE_E2E_HOME = home;
// The server gives its session token only to a window PACE opened (apps/server/src/launchKey.ts). The tests know
// this run's secret in advance and start every page with the proof that `/launch` would have left in its storage.
const launchKey = process.env.PACE_E2E_LAUNCH_KEY ?? randomBytes(32).toString('hex');
process.env.PACE_E2E_LAUNCH_KEY = launchKey;
const launchProof = createHash('sha256').update(`pace-browser:${launchKey}`).digest('hex');

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    channel: 'msedge',
    trace: 'retain-on-failure',
    storageState: { cookies: [], origins: [{ origin: `http://127.0.0.1:${PORT}`, localStorage: [{ name: 'pace.launch', value: launchProof }] }] },
  },
  webServer: {
    command: `"${process.execPath}" --import tsx apps/server/src/main.ts`,
    url: `http://127.0.0.1:${PORT}/health`,
    reuseExistingServer: false,
    // The server starts in a few seconds on a quiet machine. Set PACE_E2E_SERVER_WAIT (ms) when several copies of the suite run at once.
    timeout: Number(process.env.PACE_E2E_SERVER_WAIT ?? 60_000),
    // The exam sweep looks every second and a half here instead of every twenty seconds, so a test of it need not wait.
    // The owner's marks on the grader's test answers go to the throwaway folder too, never to the repo's own evals/marks.
    env: { PACE_PORT: String(PORT), PACE_SANDBOX_PORT: String(SANDBOX_PORT), PACE_HOME: home, PACE_TEST_CLOCK: '1', PACE_LAUNCH_KEY: launchKey, PACE_EXAM_SWEEP_MS: '1500', PACE_OWNER_MARKS_DIR: join(home, 'owner-marks') },
  },
});
