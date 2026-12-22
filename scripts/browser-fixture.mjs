import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

// Use Playwright's full Chromium (including its headless extension support),
// not the machine's Chrome profile or a developer-specific cached executable.
export const chromiumOptions = process.env.X_ROLE_BROWSER
  ? { executablePath: process.env.X_ROLE_BROWSER }
  : { channel: 'chromium' };

// Separate simultaneous runs by default; CI can supply a known artifact root.
export async function evidenceDirectory(suite) {
  const root = process.env.X_ROLE_QA_DIR;
  if (!root) return mkdtemp(resolve(tmpdir(), `role-x-${suite}-`));
  const directory = resolve(root, suite);
  await mkdir(directory, { recursive: true });
  return directory;
}
