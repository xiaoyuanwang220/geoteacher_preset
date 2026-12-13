// Keep archives: pnpm stores their paths in the desktop profile lockfile.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RELEASE_PACKAGES, resolvePackageDir } from '../packages/geospark-ai/lib/components.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const releases = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'), 'geo-teacher', 'releases');
mkdirSync(releases, { recursive: true });
const dest = mkdtempSync(join(releases, Date.now() + '-'));
function run(...args) {
  execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
}
run('scripts/release-dry-run.mjs');
for (const pkg of RELEASE_PACKAGES) {
  run(process.env.npm_execpath, 'pack', resolvePackageDir(root, pkg), '--pack-destination', dest, '--silent');
}
// Run installation in a fresh process to avoid stale module resolution after relinking.
run('scripts/setup.mjs', '--tarball-dir', dest, '--yes');
