// Puts the newest Windows installer next to the browser preview, so the
// preview's "Get the Windows app" button can download it. Skipped while the
// desktop app itself is being built (it does not need a copy of itself).
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

if (process.env.TAURI_ENV_PLATFORM) process.exit(0);
const dir = 'src-tauri/target/release/bundle/nsis';
if (!existsSync(dir)) {
  console.log('copy-installer: no installer built yet (run npm run desktop)');
  process.exit(0);
}
const newest = readdirSync(dir)
  .filter((f) => f.endsWith('-setup.exe'))
  .map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs }))
  .sort((a, b) => b.t - a.t)[0];
if (!newest) process.exit(0);
mkdirSync('dist/download', { recursive: true });
copyFileSync(join(dir, newest.f), 'dist/download/SiteAccessibilityScanner-setup.exe');
console.log('copy-installer: added ' + newest.f);
