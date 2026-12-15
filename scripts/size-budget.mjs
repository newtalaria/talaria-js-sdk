#!/usr/bin/env node
// Browser bundle-size budget. Measures what a site actually downloads, then
// fails when a number goes over its budget in size-budget.json.
//   node scripts/size-budget.mjs          print the numbers
//   node scripts/size-budget.mjs --check  exit 1 when over budget (run by npm test)
// Needs a built tree (npm run build). There is no CI: this runs in the local gate.
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'packages/browser/package.json'));
const esbuild = require('esbuild');
const budget = JSON.parse(readFileSync(join(root, 'size-budget.json'), 'utf8'));
const gz = (buf) => gzipSync(buf, { level: 9 }).length;

async function appBundle() {
  const dir = mkdtempSync(join(tmpdir(), 'talaria-size-'));
  try {
    const entry = join(dir, 'app.js');
    writeFileSync(entry, "import { Talaria } from '@newtalaria/browser';\nTalaria.init({ apiKey: 'tal_pk_x' });\n");
    await esbuild.build({
      entryPoints: [entry],
      bundle: true,
      minify: true,
      splitting: true,
      format: 'esm',
      platform: 'browser',
      outdir: join(dir, 'out'),
      nodePaths: [join(root, 'node_modules')],
      logLevel: 'silent',
    });
    const files = readdirSync(join(dir, 'out')).filter((f) => f.endsWith('.js'));
    let initial = 0;
    let lazy = 0;
    for (const f of files) {
      const size = gz(readFileSync(join(dir, 'out', f)));
      if (f === 'app.js') initial = size;
      else lazy += size;
    }
    // Chunks the entry imports statically also load up front.
    const entryText = readFileSync(join(dir, 'out', 'app.js'), 'utf8');
    for (const f of files) {
      if (f !== 'app.js' && new RegExp('from"\\./' + f.replace('.', '\\.') + '"').test(entryText)) {
        const size = gz(readFileSync(join(dir, 'out', f)));
        initial += size;
        lazy -= size;
      }
    }
    return { initial, lazy };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const iifePath = join(root, 'packages/browser/dist/talaria.browser.iife.js');
statSync(iifePath);
const app = await appBundle();
const measured = {
  'app-initial-gzip': app.initial,
  'app-lazy-gzip': app.lazy,
  'cdn-iife-gzip': gz(readFileSync(iifePath)),
};

let over = 0;
for (const [name, bytes] of Object.entries(measured)) {
  const limit = budget.limits[name];
  const ok = limit === undefined || bytes <= limit;
  if (!ok) over++;
  console.log(`${ok ? 'ok  ' : 'OVER'} ${name.padEnd(18)} ${(bytes / 1024).toFixed(1).padStart(6)} KiB gzip  (budget ${limit === undefined ? '-' : (limit / 1024).toFixed(1) + ' KiB'})`);
}
if (process.argv.includes('--check') && over) {
  console.error('size-budget: over budget. Cut the bytes, or raise the limit in size-budget.json with a reason in the PR.');
  process.exit(1);
}
