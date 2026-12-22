// Never collect files by walking an unpacked extension or developer workspace.
// Building and packaging use the same source of truth for redistributable files.
export const publicFiles = [
  'manifest.json', 'popup.html', 'ASSET-NOTICES.md',
  'THIRD-PARTY-NOTICES.txt', ...[16, 32, 48, 64, 128].map(size => `icons/icon${size}.png`)
];
export const runtimeFiles = [
  ...publicFiles, 'content.js', 'passive.js', 'settings.js', 'content.css',
  'settings.css', 'options.html', 'PRIVACY.txt', 'LICENSE'
].sort();
