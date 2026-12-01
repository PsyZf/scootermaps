import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const outDir = path.join(root, 'deploy-dist');
const appOutDir = path.join(outDir, 'app');
const websiteDir = path.join(root, 'website');

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(appOutDir, { recursive: true });

// Copy static companion website (index.html, privacy.html, styles.css, app.js, gpxParser.js) to root
fs.cpSync(websiteDir, outDir, { recursive: true });

// Ensure GitHub Pages serves underscore/static files cleanly without Jekyll filtering
fs.writeFileSync(path.join(outDir, '.nojekyll'), '');

// Export Expo Web app into /app (honoring EXPO_PUBLIC_WEB_BASE_PATH if provided)
console.log(
  `Exporting Expo Web to ${appOutDir} (baseUrl=${process.env.EXPO_PUBLIC_WEB_BASE_PATH ?? '/app'})...`
);
execSync('npx expo export --platform web --output-dir deploy-dist/app', {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    EXPO_PUBLIC_WEB_BASE_PATH:
      process.env.EXPO_PUBLIC_WEB_BASE_PATH ?? '/app',
  },
});

console.log('Static deploy bundle ready at deploy-dist/');
