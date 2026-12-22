import {publicFiles} from './runtime-files.mjs';
import { build } from 'esbuild';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const root = fileURLToPath(new URL('..', import.meta.url));
const out = resolve(root, process.env.X_ROLE_BUILD_DIR || 'dist');
// Publish only this build's known outputs. Unrelated/sync-created files in an
// existing unpacked directory are neither erased nor selected for packaging.
await mkdir(out, { recursive: true });
// Explicit inputs exclude unused assets and generated sync duplicates.
await mkdir(resolve(out, 'icons'), { recursive: true });
for (const path of publicFiles) await cp(resolve(root, 'public', path), resolve(out, path));
// Chrome can open the packaged plain-text privacy policy directly from settings.
await cp(resolve(root, 'public/PRIVACY.md'), resolve(out, 'PRIVACY.txt'));
const common = {
  bundle: true, target: ['chrome111'], sourcemap: false, minify: false,
  legalComments: 'inline', banner: {js: '/*! Role-X · Copyright (c) 2026 Arshia Ghaffarian. MIT; includes third-party material. See LICENSE and THIRD-PARTY-NOTICES.txt. */'}
};
await build({ ...common, entryPoints: [resolve(root, 'src/content/index.ts')], outfile: resolve(out, 'content.js'), format: 'iife' });
await build({ ...common, entryPoints: [resolve(root, 'src/passive/main.ts')], outfile: resolve(out, 'passive.js'), format: 'iife' });
await build({ ...common, entryPoints: [resolve(root, 'src/settings.ts')], outfile: resolve(out, 'settings.js'), format: 'esm' });
async function styles(files, name) {
  const source = await Promise.all(files.map(path => readFile(resolve(root, 'src/styles', path), 'utf8')));
  await writeFile(resolve(out, name), source.join('\n'));
}
await styles(['graphite-theme.css', 'badges.css', 'role.css'], 'content.css');
await styles(['graphite-theme.css', 'badges.css', 'popup.css', 'settings.css'], 'settings.css');
const popup = await readFile(resolve(out, 'popup.html'), 'utf8');
await writeFile(resolve(out, 'options.html'), popup.replace('<body>', '<body class="options">'));
await cp(resolve(root, 'LICENSE'), resolve(out, 'LICENSE'));
console.log(`Built unpacked Role-X in ${out}/ (only selected runtime files; upstream reference excluded).`);
