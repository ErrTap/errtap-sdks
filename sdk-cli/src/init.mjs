import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import cli from '../package.json' with { type: 'json' };
import { detectManager, install, launcher } from './manager.mjs';
import { dirname, relative, resolve, sep } from 'node:path';
import { configuration, destination, localEnv } from './connection.mjs';
import { detectPlatform, labels, runtimeSDKs } from './project.mjs';
import { bold, interactive, intro, item, outro, problem, step, ui as terminal, uninterrupted } from './terminal.mjs';
import { confirmPlan, wizard } from './wizard.mjs';

import { usesWebpack } from './next-upgrade.mjs';

const targets = {
  next: ['@errtap/next', '^0.7.0', 'NEXT_PUBLIC_'],
  vite: ['@errtap/browser', '^0.6.3', 'VITE_'],
  node: ['@errtap/node', '^0.5.3', ''],
  expo: ['@errtap/react-native', '^0.5.5', 'EXPO_PUBLIC_'],
};

const client = `import { init } from '@errtap/next/client';

const dsn = process.env.NEXT_PUBLIC_ERRTAP_DSN;
if (dsn) init({
  dsn,
  environment: process.env.NODE_ENV,
  release: process.env.NEXT_PUBLIC_ERRTAP_RELEASE || process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA,
});
`;

const server = `const dsn = process.env.ERRTAP_DSN || process.env.NEXT_PUBLIC_ERRTAP_DSN;

export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || !dsn) return;
  const { init } = await import('@errtap/next/server');
  init({
    dsn,
    environment: process.env.NODE_ENV,
    release: process.env.NEXT_PUBLIC_ERRTAP_RELEASE || process.env.ERRTAP_RELEASE || process.env.VERCEL_GIT_COMMIT_SHA,
  });
}

export async function onRequestError(error, request, context) {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || !dsn) return;
  const { onRequestError: report } = await import('@errtap/next/server');
  await report(error, request, context);
}
`;

function bootstrap(platform, sdk, prefix) {
  const env = platform === 'vite' ? 'import.meta.env' : 'process.env';
  const environment = { node: 'process.env.NODE_ENV', vite: 'import.meta.env.MODE', expo: "__DEV__ ? 'development' : 'production'" };
  return `import { init } from '${sdk}';

const dsn = ${env}.${prefix}ERRTAP_DSN;
if (dsn) init({
  dsn,
  environment: ${environment[platform]},
  release: ${env}.${prefix}ERRTAP_RELEASE,
});
`;
}

function read(path) {
  if (!existsSync(path)) return '';
  if (!lstatSync(path).isFile()) throw new Error('Expected a regular file at ' + path);
  return readFileSync(path, 'utf8');
}

export async function init(options) {
  const ui = interactive && options.wizard !== false ? terminal : null;
  const manifest = read('package.json');
  if (!manifest) throw problem('Run this command in the app directory containing package.json.', 'You are in ' + process.cwd());
  const pkg = JSON.parse(manifest);
  if (!options.login) options.packageManager ??= detectManager(pkg);
  const before = JSON.stringify(pkg);
  const app = pkg.name || 'this app';
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const existing = runtimeSDKs.filter(name => Object.hasOwn(deps, name));
  const addingPlatform = options.platform && !existing.includes(targets[options.platform][0]);
  const fresh = options.login || options.browser || options.dsn || options.entry || options.replace || addingPlatform;
  if (options.upgrade || (existing.length && !fresh)) {
    if (!existing.length) throw problem('No direct ErrTap SDK dependency found.', 'Use errtap init for a new app.');
    intro(options.upgrade ? 'Upgrade ' + app : 'Welcome back to ' + app, !options.upgrade && !options.home);
    item('ok', 'Detected ' + existing.join(', ') + ' in package.json');
    if (!options.upgrade && !ui) {
      return outro('Existing installation preserved. Run errtap upgrade --dry-run to review SDK updates.');
    }
    const { upgrade } = await import('./upgrade.mjs');
    return upgrade({ options: { ...options, upgrade: true }, existing, manifest, pkg, ui });
  }
  const detected = detectPlatform(deps);
  const local = localEnv();
  intro(options.login ? 'Connect ' + app : 'Set up ' + app, !options.login && !options.home);
  if (ui && !await wizard(options, detected, pkg, local, ui)) return outro('Cancelled. No files changed.');
  const platform = options.platform || detected;
  if (!Object.hasOwn(targets, platform)) throw new Error('Automatic setup supports Next.js, Vite, Node and Expo. Use manual SDK setup for this framework.');
  if (!options.login && options.sourcemaps && !['next', 'vite'].includes(platform)) throw new Error('Use sourcemaps upload directly for Node or Expo.');
  if (platform === 'next' && options.entry) throw new Error('Next.js uses instrumentation files. Omit --entry.');
  const [sdk, version, prefix] = targets[platform];
  const key = prefix + 'ERRTAP_DSN';
  const current = local[key];
  let dsn = options.browser ? undefined : configuration({ dsn: options.dsn }).dsn;
  if (dsn) destination({ dsn });
  if (!dsn && !options.browser && !options.dryRun) throw problem('No project DSN found.', 'Pass --dsn, set ERRTAP_DSN or use --browser.');
  const old = read('.env.local');
  const updateEnv = current !== dsn || !current;
  if (updateEnv && current !== undefined && !options.replace) {
    throw new Error('Existing ' + key + ' differs in .env.local. Use --replace to change it.');
  }
  const setting = new RegExp('^([ \t]*(?:export[ \t]+)?' + key + '[ \t]*=[ \t]*)([^\r\n]*)', 'gm');
  if (updateEnv && current !== undefined) {
    const matches = [...old.matchAll(setting)];
    if (matches.length !== 1 || ![current, '"' + current + '"', "'" + current + "'"].includes(matches[0][2].trim())) {
      throw new Error('Remove duplicate or complex ' + key + ' entries before using --replace.');
    }
  }
  const changes = new Map();
  const notes = [];
  if (!options.login) planApp({ pkg, manifest, before, deps, sdk, version, platform, prefix, options, changes, notes });
  const originals = new Map([...changes.keys()].map(path => [path, existsSync(path) ? read(path) : null]));
  const plan = { changes, originals, env: updateEnv && key };
  if (options.dryRun && !options.login) item('info', 'Package manager: ' + options.packageManager + (options.install ? ' (would install)' : ' '));
  if (!await confirmPlan(plan, options, ui)) return outro('Cancelled. No files changed.');
  if (options.dryRun) return outro('Dry run. No files changed.');
  if (options.browser) {
    const { pair } = await import('./pair.mjs');
    dsn = await pair({ ...options, platform });
  }
  for (const [path, original] of originals) {
    if ((existsSync(path) ? read(path) : null) !== original) throw new Error(path + ' changed during setup. Please retry.');
  }
  if (updateEnv) {
    if (old !== read('.env.local')) throw new Error('.env.local changed during setup. Please retry.');
    const nl = old.includes('\r\n') ? '\r\n' : '\n';
    changes.set('.env.local', current === undefined
      ? old + (old && !old.endsWith('\n') ? nl : '') + key + '=' + dsn + nl
      : old.replace(setting, (_, left) => left + dsn));
  }
  step('Applying');
  for (const [path, content] of changes) {
    const exists = path === '.env.local' ? existsSync(path) : originals.get(path) !== null;
    if (exists && !lstatSync(path).isFile()) throw new Error('Expected a regular file at ' + path);
    writeFileSync(path, content, { flag: exists ? 'w' : 'wx', mode: path === '.env.local' ? 0o600 : 0o644 });
    item('ok', (exists ? 'Updated ' : 'Created ') + path);
  }
  if (options.install) {
    await uninterrupted(() => install(options.packageManager));
  } else if (!options.login && changes.has('package.json')) {
    notes.unshift('Run ' + options.packageManager + ' install to update dependencies and the lockfile.');
  }
  const run = launcher(options.packageManager ?? 'npm', { ...pkg.dependencies, ...pkg.devDependencies });
  if (ui) {
    const { offerTest } = await import('./checks.mjs');
    await offerTest(dsn, ui);
  }
  step('Next steps');
  for (const note of ['Set ' + key + ' in your deployment environment.', ...notes, 'Verify access any time with ' + bold(run + ' doctor')]) item('info', note);
  outro(labels[platform] + (options.login ? ' connected.' : ' configured. Start your app and errors will appear in Issues.'));
}

function planApp({ pkg, manifest, before, deps, sdk, version, platform, prefix, options, changes, notes }) {
  const create = (path, content) => {
    if (!existsSync(path)) changes.set(path, content);
    else if (read(path) !== content) throw new Error('Existing ' + path + ' needs a manual merge. No files changed.\n' + content);
  };
  if (platform === 'next') {
    const base = !existsSync('app') && !existsSync('pages') && (existsSync('src/app') || existsSync('src/pages')) ? 'src/' : '';
    if (base && !lstatSync('src').isDirectory()) throw new Error('Expected a local src directory.');
    for (const [name, code] of [['instrumentation', server], ['instrumentation-client', client]]) {
      const path = base + name + '.js';
      const existing = ['', 'src/'].flatMap(root => ['js', 'ts', 'mjs', 'tsx'].map(ext => root + name + '.' + ext)).find(p => p !== path && existsSync(p));
      if (existing) throw new Error('Merge this into ' + existing + ' manually. No files changed.\n' + code);
      create(path, code);
    }
    notes.push('The client instrumentation hook requires Next.js 15.3 or newer.');
  } else {
    const file = platform === 'node' ? 'errtap.mjs' : 'errtap.js';
    create(file, bootstrap(platform, sdk, prefix));
    const candidates = platform === 'vite' ? ['src/main.tsx', 'src/main.ts', 'src/main.jsx', 'src/main.js'] :
      platform === 'expo' ? ['index.js', 'App.tsx', 'App.js', 'app/_layout.tsx', 'src/app/_layout.tsx'] : [];
    const entry = options.entry || candidates.find(existsSync);
    if (entry) {
      if (relative(process.cwd(), realpathSync(entry)).startsWith('..') || !/\.[cm]?[jt]sx?$/.test(entry) || resolve(entry) === resolve(file)) {
        throw new Error('Choose a JavaScript or TypeScript entry inside the app.');
      }
      if (platform === 'node' && (/\.cjs$/.test(entry) || (/\.js$/.test(entry) && pkg.type !== 'module'))) {
        throw new Error('CommonJS apps should omit --entry and preload errtap.mjs with node --import.');
      }
      const original = read(entry);
      const path = relative(dirname(entry), file).split(sep).join('/');
      const statement = "import '" + (path.startsWith('.') ? path : './' + path) + "';";
      if (!original.includes(statement)) {
        if (/@errtap\/|^#!|^\s*['"]use |module\.exports|\brequire\(/m.test(original)) {
          throw new Error('Review existing initialization or directives in ' + entry + ' before adding ' + statement);
        }
        changes.set(entry, statement + '\n' + original);
      }
      if (platform === 'node') notes.push('Load .env.local with node --env-file=.env.local during development.');
    } else {
      notes.push(platform === 'node' ? 'Start Node with node --env-file=.env.local --import ./errtap.mjs <entry>.' : "Import './errtap.js' in your entry file.");
    }
  }

  if (!deps[sdk]) (pkg.dependencies ??= {})[sdk] = version;
  if (options.sourcemaps) {
    const next = platform === 'next';
    const command = 'errtap sourcemaps upload ' + (next ? '.next' : 'dist') + ' --delete --platform ' + platform;
    if (!pkg.scripts?.build) throw new Error('Define a build script before enabling source maps.');
    if (pkg.scripts.postbuild && pkg.scripts.postbuild !== command) {
      throw new Error('Existing postbuild preserved. Merge this command manually: ' + command);
    }
    const scripts = pkg.scripts;
    const suffix = ' && ' + command;
    if (!scripts.build.endsWith(suffix)) {
      if (scripts.build.includes('errtap sourcemaps') || scripts.build.includes('errtap-upload-sourcemaps')) {
        throw new Error('A source map uploader is already in the build script. Review it before enabling uploads.');
      }
      if (options.packageManager === 'npm') scripts.postbuild = command;
      else {
        // Modern Yarn and some pnpm configurations skip implicit postbuild hooks.
        if (scripts.postbuild === command) delete scripts.postbuild;
        scripts.build += suffix;
      }
    }
    if (!deps['@errtap/cli']) (pkg.devDependencies ??= {})['@errtap/cli'] = '^' + cli.version;
    const webpack = next && usesWebpack(deps.next, scripts.build);
    if (webpack == null) notes.push('Unknown Next.js compiler. For Webpack, enable experimental.serverSourceMaps.');
    const setting = next
      ? 'productionBrowserSourceMaps: true' + (webpack ? ', experimental: { serverSourceMaps: true }' : '')
      : "build: { sourcemap: 'hidden' }";
    const existing = ['ts', 'js', 'mjs', 'cjs', 'mts', 'cts'].find(ext => existsSync(platform + '.config.' + ext));
    if (existing) {
      const path = platform + '.config.' + existing;
      const original = read(path);
      // Only change a recognizable, static object. Do not evaluate a project's config.
      const start = /^(?:export default |module\.exports = |const nextConfig(?:\s*:\s*NextConfig)? = )(?:defineConfig\()?\{/m;
      const hasSettings = next ? /productionBrowserSourceMaps|experimental/ : /\bbuild\b/;
      if (start.test(original) && !hasSettings.test(original) && !original.includes('...')) {
        changes.set(path, original.replace(start, match => match + '\n  ' + setting + ','));
      } else {
        notes.push('Check ' + path + ' for ' + setting + '.');
      }
    } else create(platform + '.config.mjs', 'export default { ' + setting + ' };\n');
    notes.push('Before ' + options.packageManager + ' run build, export ' + prefix + 'ERRTAP_RELEASE and set ERRTAP_AUTH_TOKEN in CI. Block deploys on failure.');
  }
  if (JSON.stringify(pkg) !== before) {
    changes.set('package.json', JSON.stringify(pkg, null, manifest.match(/\n([ \t]+)"/)?.[1] || 2) + '\n');
  }
}
