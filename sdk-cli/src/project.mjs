import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { configuration, destination, localEnv } from './connection.mjs';
import { detectManager, launcher } from './manager.mjs';

export const labels = { next: 'Next.js', vite: 'Vite', expo: 'Expo', node: 'Node.js' };
export const runtimeSDKs = ['@errtap/next', '@errtap/browser', '@errtap/node', '@errtap/react-native', '@errtap/nestjs',
  '@errtap/vue', '@errtap/nuxt', '@errtap/fastify'];

export function detectPlatform(deps) {
  return ['next', 'expo', 'vite'].find(name => deps[name]) ||
    (deps['react-native'] || deps['@nestjs/core'] || deps.react ? null : 'node');
}

const direct = /\berrtap-upload-sourcemaps\b|\berrtap\s+sourcemaps\s+upload\b/g;
const wrapped = /errtap-upload-sourcemaps|@errtap\/next\/upload-sourcemaps|errtap['"\s,]+sourcemaps['"\s,]+upload/;

/** Scripts that upload maps, directly or through a local file such as "node scripts/maps.mjs". Reads files, never runs them. */
export function findUploaders(scripts = {}) {
  const found = [], files = new Set();
  // Build hooks first, so a shared helper is attributed to the build.
  const names = Object.keys(scripts).sort((a, b) => /^(post)?build$/.test(b) - /^(post)?build$/.test(a));
  for (const script of names) {
    const command = String(scripts[script]);
    for (const _ of command.matchAll(direct)) found.push({ script, command });
    for (const [, file] of command.matchAll(/(?:^|[\s;&])(?:node|bun|tsx|sh|bash)\s+(?:run\s+)?(?:--\S+\s+)*([\w@./-]+\.(?:[cm]?[jt]s|sh))(?=$|[\s;&])/g)) {
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.size > 1e6 || files.has(join(file))) continue;
      if (relative(realpathSync('.'), realpathSync(file)).startsWith('..') || !wrapped.test(readFileSync(file, 'utf8'))) continue;
      files.add(join(file));
      found.push({ script, command, file: join(file) });
    }
  }
  return found;
}

function installed(name) {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    const path = join(dir, 'node_modules', name, 'package.json');
    if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8')).version;
    if (dirname(dir) === dir) return null;
  }
}

/** Local facts only: no network, no key material in the result. */
export function inspect(options = {}) {
  const pkg = existsSync('package.json') ? JSON.parse(readFileSync('package.json', 'utf8')) : null;
  const deps = { ...pkg?.devDependencies, ...pkg?.dependencies };
  const app = { name: pkg?.name ?? null, platform: null, version: null, manager: null, launcher: 'npx @errtap/cli@latest', sdks: [], uploaders: [] };
  if (pkg) {
    app.platform = detectPlatform(deps);
    if (app.platform !== 'node') app.version = app.platform && installed(app.platform);
    try { app.manager = detectManager(pkg); app.launcher = launcher(app.manager, deps); } catch { /* shown as undetected */ }
    app.sdks = runtimeSDKs.filter(name => deps[name]).map(name => ({ name, range: deps[name], installed: installed(name) }));
    app.uploaders = findUploaders(pkg.scripts).map(({ script, file }) => ({ script, ...(file && { file }) }));
  }
  let config = null, access = { dsn: false };
  try {
    config = configuration({ ...options, useLocal: true });
    if (config.dsn) {
      const { origin, number } = destination(config);
      access = { dsn: true, origin, project: number };
    }
  } catch (error) {
    access.problem = error.message;
  }
  access.release = config?.release ?? null;
  access.uploadToken = process.env.ERRTAP_AUTH_TOKEN ? 'environment' : config?.token ? 'local' : null;
  return { app, access, config };
}

/** Public build variables that carry a private upload token end up in the browser bundle. */
export function exposedTokens() {
  return Object.entries({ ...localEnv(), ...process.env })
    .filter(([key, value]) => /^(NEXT_PUBLIC_|VITE_|EXPO_PUBLIC_)/.test(key) && /^et[um]_/.test(value))
    .map(([key]) => key);
}

export function describe(app) {
  if (!app.name && !app.manager) return 'No package.json here';
  return [app.platform ? labels[app.platform] + (app.version ? ' ' + app.version : '') : 'Framework not detected', app.manager ?? 'package manager not detected'].join(' · ');
}
