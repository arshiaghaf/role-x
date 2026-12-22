import { execFileSync } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, utimes } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { runtimeFiles } from './runtime-files.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = resolve(root, process.env.X_ROLE_BUILD_DIR || 'dist');
const { version } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const manifest = JSON.parse(await readFile(resolve(dist, 'manifest.json'), 'utf8'));
if (manifest.version !== version) throw new Error('Package and built manifest versions do not match.');
const archive = resolve(root, `role-x-${version}-unpacked.zip`);

// Work beside the final output and replace it only after a successful ZIP. A
// failed build, missing file, or interrupted zipper must not erase a good ZIP.
const stage = await mkdtemp(resolve(root, '.role-x-package-'));
try {
  const stamp = new Date('2000-01-01T00:00:00Z');
  for (const file of runtimeFiles) {
    const target = resolve(stage, file);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(resolve(dist, file), target);
    await chmod(target, 0o644);
    await utimes(target, stamp, stamp);
  }
  const temporaryZip = resolve(stage, 'package.zip');
  execFileSync('zip', ['-X', '-q', temporaryZip, ...runtimeFiles], {
    cwd: stage, env: { ...process.env, TZ: 'UTC' }, stdio: 'inherit'
  });
  await rename(temporaryZip, archive);
} finally {
  await rm(stage, { recursive: true, force: true });
}
console.log(`Packaged ${runtimeFiles.length} runtime files: ${archive}`);
