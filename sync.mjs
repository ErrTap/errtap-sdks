#!/usr/bin/env node
// Generate the published single-file SDKs from the shared source in sdk/sdk-js.
// PUBLISHING.md requires dependency-free tarballs (no build step at install
// time), so this is codegen, not a package dependency: edit sdk/sdk-js, then
//   node sdk/sync.mjs          # rewrite the generated files
//   node sdk/sync.mjs --check  # exit 1 if a generated file is stale (CI)
// @errtap/react-native stays hand-written — its send pipeline intentionally
// diverges (platform tags, per-event context). Its tests compare valid DSNs
// with the shared parser on runtimes with and without full URL support.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SDK = dirname(fileURLToPath(import.meta.url));

const HEADER = `// GENERATED FILE — do not edit. Source: sdk/sdk-js (telemetry.js + core.js + %GLUE%).
// Regenerate with: node sdk/sync.mjs
`;

const telemetry = readFileSync(join(SDK, 'sdk-js/telemetry.js'), 'utf8');
const TARGETS = [
  { glue: 'link.mjs', out: 'sdk-cli/src/link.mjs' },
  { glue: 'telemetry.js', out: 'sdk-react-native/telemetry.js' },
  { glue: 'browser.js', out: 'sdk-js-browser/index.js' },
  { glue: 'node.js', out: 'sdk-node/index.js' },
];

function generate(glueFile) {
  if (glueFile === 'link.mjs') {
    const uploader = readFileSync(join(SDK, 'sdk-next/upload-sourcemaps.mjs'), 'utf8');
    const helpers = uploader.match(/\/\*\*\n \* Pair every map[\s\S]*?(?=async function walk\()/)?.[0];
    if (!helpers?.includes('export function serverFile')) throw new Error('Missing Next.js map helpers');
    return "// GENERATED from sdk-next/upload-sourcemaps.mjs by sdk/sync.mjs\nimport { createHash } from 'node:crypto';\nimport { lstat, open, readFile, unlink } from 'node:fs/promises';\nimport { basename, dirname, join, relative, sep } from 'node:path';\n\n" + helpers.trimEnd() + '\n';
  }
  if (glueFile === 'telemetry.js') return '// GENERATED from sdk-js/telemetry.js by sdk/sync.mjs\n' + telemetry;
  const helpers = telemetry.replace('export function createDelivery', 'function createDelivery')
    .replace('export function stringifySafely', 'function stringifySafely')
    .replace('export function exceptionPayload', 'function exceptionPayload')
    .replace('export function rejectionExtra', 'function rejectionExtra')
    .replace('export function createTelemetry', 'function createTelemetry')
    .replace('export function transportFetch', 'function transportFetch')
    .replace('export function wrapFetch', 'function wrapFetch');
  const core = readFileSync(join(SDK, 'sdk-js/core.js'), 'utf8')
    .replace(/^import .* from '.\/telemetry\.js';\n/m, '')
    .replace(/^export \{ getTraceContext \};\n/m, '')
    // configure connects the shared entrypoint sources; published packages do
    // not expose it as a supported application API.
    .replace('export function addBreadcrumb(', glueFile === 'browser.js' ? 'export function addBreadcrumb(' : 'function addBreadcrumb(')
    .replace('export function configure(', 'function configure(')
    .replace('export async function captureFatal(', 'async function captureFatal(')
    // browser.js feeds it; it is plumbing, not application API
    .replace('export function sendVitals(', 'function sendVitals(');
  const glue = readFileSync(join(SDK, 'sdk-js', glueFile), 'utf8')
    .replace(/^import .* from '.\/telemetry\.js';\n/m, '')
    .replace("'../sdk-node/scope.js'", "'./scope.js'")
    // core is concatenated above — drop the import and the re-export of core's own exports
    .replace(/^import .* from '\.\/core\.js';\n/m, '')
    .replace(/^export \{[^}]*\};\n/m, '');
  return `${HEADER.replace('%GLUE%', glueFile)}\n${helpers}\n${core.trimEnd()}\n\n${glue.trimStart()}`;
}

const check = process.argv.includes('--check');
let stale = 0;

for (const { glue, out } of TARGETS) {
  const next = generate(glue);
  const outPath = join(SDK, out);
  const current = existsSync(outPath) ? readFileSync(outPath, 'utf8') : '';
  if (current === next) continue;
  if (check) {
    console.error(`stale: sdk/${out} — run \`node sdk/sync.mjs\``);
    stale++;
  } else {
    writeFileSync(outPath, next);
    console.log(`wrote sdk/${out}`);
  }
}

if (check && stale) process.exit(1);
if (!stale) console.log(check ? 'generated SDKs are in sync' : 'done');
