import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Builds the CLI once, before any test file starts. The tests spawn `dist/index.js`, and when each
 * file built it on its own they raced: tsup empties `dist` before writing, so one file's build could
 * delete the bundle another was about to run.
 */
export default function setup() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  execSync('npm run build -w opsdraw', { cwd: repoRoot, stdio: 'inherit' });
}
