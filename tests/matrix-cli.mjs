import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('..', import.meta.url));
const browserCache = join(project, '.playwright-browsers');
const scratch = join(browserCache, 'tmp');
const playwrightCli = createRequire(import.meta.url).resolve('@playwright/test/cli');
mkdirSync(scratch, { recursive: true });

const result = spawnSync(process.execPath, [playwrightCli, ...process.argv.slice(2)], {
  cwd: project,
  env: {
    ...process.env,
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || browserCache,
    TMPDIR: scratch,
    TEMP: scratch,
    TMP: scratch,
  },
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
