#!/usr/bin/env node
// Emits sdk-options.json (CFG-7): every init option per package, read from the
// TypeScript option interfaces and their doc comments. The docs configuration
// pages are generated from this file. Run: node scripts/sdk-options.mjs [--check]
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'packages/core/package.json'));
const ts = require('typescript');

const ENV = {
  apiKey: 'TALARIA_API_KEY',
  url: 'TALARIA_URL',
  release: 'TALARIA_RELEASE',
  commitSha: 'TALARIA_COMMIT_SHA',
  serviceName: 'TALARIA_SERVICE_NAME',
  serviceVersion: 'TALARIA_SERVICE_VERSION',
};
const BROWSER_ENV = { apiKey: 'NEXT_PUBLIC_TALARIA_BROWSER_API_KEY or VITE_TALARIA_BROWSER_API_KEY (bundler-exposed)' };

const SOURCES = [
  { pkg: '@newtalaria/browser', file: 'packages/browser/src/types.ts', type: 'TalariaInitOptions', role: 'client', env: { ...ENV, ...BROWSER_ENV, serviceName: undefined, serviceVersion: undefined } },
  { pkg: '@newtalaria/node', file: 'packages/node/src/types.ts', type: 'TalariaNodeInitOptions', role: 'server', env: ENV },
  { pkg: '@newtalaria/nextjs/edge', file: 'packages/nextjs/src/edge/index.ts', dir: 'packages/nextjs', type: 'EdgeInitOptions', role: 'edge', env: ENV },
];

function version(dir) {
  return JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')).version;
}

function extract({ file, type, env }) {
  const program = ts.createProgram([join(root, file)], { strict: true, skipLibCheck: true, noEmit: true });
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(join(root, file));
  let decl;
  ts.forEachChild(sf, (node) => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === type) decl = node;
  });
  if (!decl) throw new Error(type + ' not found in ' + file);
  const t = checker.getTypeAtLocation(decl);
  return checker
    .getPropertiesOfType(t)
    .map((prop) => {
      const d = prop.valueDeclaration ?? prop.declarations?.[0];
      const description = ts.displayPartsToString(prop.getDocumentationComment(checker)).replace(/\s+/g, ' ').trim();
      const deprecated = prop.getJsDocTags(checker).some((tag) => tag.name === 'deprecated' || tag.name === 'internal');
      const typeText = d ? checker.typeToString(checker.getTypeOfSymbolAtLocation(prop, d)).replace(/ \| undefined$/, '') : 'unknown';
      const def =
        /\bDefaults?:?\s+(?:is\s+)?\`([^\`]+)\`/i.exec(description)?.[1]?.trim() ??
        /\bDefaults?:?\s+(?:is\s+)?([\w-]+)(?=[\s.;),]|$)/i.exec(description)?.[1]?.trim() ??
        null;
      return {
        name: prop.name,
        type: typeText,
        required: !(prop.flags & ts.SymbolFlags.Optional),
        default: def,
        env: env[prop.name] ?? null,
        description,
        _skip: deprecated,
      };
    })
    .filter((o) => !o._skip)
    .map(({ _skip, ...o }) => o)
    .sort((a, b) => (a.required === b.required ? a.name.localeCompare(b.name) : a.required ? -1 : 1));
}

const out = {
  schemaVersion: 1,
  repo: 'newtalaria/talaria-js-sdk',
  generatedBy: 'scripts/sdk-options.mjs',
  packages: Object.fromEntries(
    SOURCES.map((s) => [
      s.pkg,
      { version: version(s.dir ?? dirname(dirname(s.file))), role: s.role, options: extract(s) },
    ]),
  ),
  derived: {
    '@newtalaria/react': { optionsFrom: '@newtalaria/browser' },
    '@newtalaria/nextjs': { client: '@newtalaria/browser', server: '@newtalaria/node', edge: '@newtalaria/nextjs/edge' },
  },
};
const text = JSON.stringify(out, null, 2) + '\n';
const target = join(root, 'sdk-options.json');
if (process.argv.includes('--check')) {
  const current = (() => { try { return readFileSync(target, 'utf8'); } catch { return ''; } })();
  if (current !== text) {
    console.error('sdk-options.json is stale: run node scripts/sdk-options.mjs');
    process.exit(1);
  }
  console.log('sdk-options.json is current');
} else {
  writeFileSync(target, text);
  console.log('wrote sdk-options.json (' + Object.values(out.packages).map((p) => p.options.length).join(' + ') + ' options)');
}
