// Resize the user's exported dark Role-X artwork. No redraw or generated variant.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const source = resolve(root, process.argv[2] || 'assets/role-x-dark-1024.png');
const original = await readFile(source);
if (!original.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    original.readUInt32BE(16) !== 1024 || original.readUInt32BE(20) !== 1024) {
  throw new Error('Expected the 1024 × 1024 exported Role-X dark PNG.');
}
const directory = resolve(root, 'public/icons');
await mkdir(directory, { recursive: true });
for (const size of [16, 32, 48, 64, 128]) {
  const output = resolve(directory, `icon${size}.png`);
  if (output === source) throw new Error('The original export must not be overwritten.');
  execFileSync('/usr/bin/sips', ['--resampleHeightWidth', String(size), String(size), source, '--out', output], { stdio: 'pipe' });
  const result = await readFile(output);
  if (result.readUInt32BE(16) !== size || result.readUInt32BE(20) !== size) throw new Error(`Invalid ${size}px output.`);
}
if (!(await readFile(source)).equals(original)) throw new Error('The source export changed.');
console.log(`Resized exact Role-X dark export to 16/32/48/64/128px; source SHA-256 ${createHash('sha256').update(original).digest('hex')}.`);
