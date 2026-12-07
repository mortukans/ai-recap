// Start the Expo web build in screenshot mode (demo data, no backend) for the Playwright capture.
// Usage: node apps/mobile/scripts/screens/serve-web.mjs [port]   (default 8095)
// - EXPO_PUBLIC_SCREENSHOT_MODE=1 → the web database is seeded with fictional demo recordings.
// - The Supabase / RevenueCat env vars are blanked so the web build never talks to production.
// - BROWSER=none stops Expo from opening a browser tab.
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const port = process.argv[2] ?? '8095';

// The web database (src/db/client.web.ts) loads sql.js from /sql-wasm.js at runtime; serve it from
// public/ (git-ignored copies) so it is never part of any app bundle.
const require = createRequire(path.join(appDir, 'package.json'));
const sqlJsDist = path.dirname(require.resolve('sql.js/dist/sql-wasm.js'));
mkdirSync(path.join(appDir, 'public'), { recursive: true });
for (const f of ['sql-wasm.js', 'sql-wasm.wasm']) copyFileSync(path.join(sqlJsDist, f), path.join(appDir, 'public', f));

// --no-dev: __DEV__ is false, so internal-only UI (Settings → Developer) and dev overlays stay out of
// the screenshots — the screens look exactly like the App Store build.
const child = spawn('npx', ['expo', 'start', '--web', '--port', port, '--no-dev', '--minify'], {
  cwd: appDir,
  stdio: 'inherit',
  shell: true,
  env: {
    ...process.env,
    BROWSER: 'none',
    EXPO_PUBLIC_SCREENSHOT_MODE: '1',
    EXPO_PUBLIC_SUPABASE_URL: '',
    EXPO_PUBLIC_SUPABASE_ANON_KEY: '',
    EXPO_PUBLIC_REVENUECAT_IOS_KEY: '',
    EXPO_PUBLIC_REVENUECAT_ANDROID_KEY: '',
  },
});
child.on('exit', (code) => process.exit(code ?? 0));
