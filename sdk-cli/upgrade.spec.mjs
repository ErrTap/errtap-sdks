import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./src/cli.mjs', import.meta.url));
const legacy = {
  scripts: { build: 'next build --webpack', postbuild: 'errtap-upload-sourcemaps && node verify.js' },
  dependencies: { next: '16.4.6', '@errtap/next': '^0.6.4' },
};
const config = [
  "import type { NextConfig } from 'next';",
  'const config: NextConfig = {',
  '  productionBrowserSourceMaps: true,',
  '  experimental: {',
  '    // preserve custom settings',
  '    optimizePackageImports: ["widgets"],',
  '  },',
  '  webpack(config) { return config; },',
  '};',
  'export default config;',
].join('\r\n');

function app(t, pkg = legacy) {
  const cwd = mkdtempSync(join(tmpdir(), 'errtap-upgrade-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (file, text, mode) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text, { mode });
  };
  const read = file => readFileSync(join(cwd, file), 'utf8');
  const exists = file => existsSync(join(cwd, file));
  write('package.json', JSON.stringify(pkg, null, '\t').replaceAll('\n', '\r\n'));
  write('registry.mjs', [
    'globalThis.fetch = async url => {',
    '  if (process.env.OFFLINE) throw Error("offline");',
    '  const name = decodeURIComponent(new URL(url).pathname.split("/")[1]);',
    '  return Response.json({ name, version: process.env.VERSION || (name === "@errtap/next" ? "0.7.0" : "0.5.3") });',
    '};',
  ].join('\n'));
  const run = async (args, env = {}, fail = false) => {
    const result = await promisify(execFile)(process.execPath, ['--import', './registry.mjs', cli, ...args.split(' ')], {
      cwd, env: { PATH: cwd, CI: '1', ...env },
    }).catch(error => error);
    assert.equal(result.code ?? 0, fail ? 1 : 0, result.stdout + result.stderr);
    return result.stdout + result.stderr;
  };
  return { run, write, read, exists, cwd };
}

test('existing setup is detected without credentials, supports preview and upgrades once', async t => {
  const { read, write, run, exists } = app(t);
  const original = read('package.json');
  const preserve = {
    'src/instrumentation.ts': 'export async function register() { /* custom setup */ }',
    'src/instrumentation-client.ts': "import '@errtap/next/client';",
    '.env.local': 'ERRTAP_DSN=custom\nNEXT_PUBLIC_ERRTAP_DSN=other\n',
  };
  for (const [file, text] of Object.entries(preserve)) write(file, text);
  write('next.config.ts', config);
  assert.match(await run('init --no-wizard', { OFFLINE: 'yes' }), /Detected @errtap\/next[\s\S]*upgrade/);
  assert.match(await run('upgrade --sourcemaps --dry-run'), /\^0\.6\.4 → \^0\.7\.0/);
  assert.equal(read('next.config.ts'), config);
  assert.equal(read('package.json'), original);
  await run('upgrade --no-wizard --no-install --sourcemaps');
  assert.equal(read('package.json'), original.replace('^0.6.4', '^0.7.0'));
  assert.equal(read('next.config.ts'), config.replace('experimental: {', 'experimental: {\r\n    serverSourceMaps: true,'));
  assert.match(await run('upgrade --no-wizard --sourcemaps'), /No changes needed/);
  for (const [file, text] of Object.entries(preserve)) assert.equal(read(file), text);
  assert.ok(!exists('instrumentation.js') && !exists('next.config.mjs'));
});

test('uses latest stable SDK versions for existing dependencies without moving or widening pins', async t => {
  const { run, read, exists } = app(t, {
    dependencies: { '@errtap/node': '0.4.0', other: 'workspace:*' },
    devDependencies: { '@errtap/nestjs': '~0.4.0', '@errtap/cli': '^0.1.0' },
  });
  await run('upgrade --no-install', { VERSION: '0.8.2' });
  assert.deepEqual(JSON.parse(read('package.json')), {
    dependencies: { '@errtap/node': '0.8.2', other: 'workspace:*' },
    devDependencies: { '@errtap/nestjs': '~0.8.2', '@errtap/cli': '^0.1.0' },
  });
  assert.ok(!exists('.env.local') && !exists('errtap.mjs'));
});

test('upgrades the framework packages the dashboard suggests upgrading', async t => {
  for (const name of ['@errtap/vue', '@errtap/nuxt', '@errtap/fastify']) {
    const { run, read } = app(t, { dependencies: { [name]: '^0.1.0' } });
    await run('upgrade --no-install', { VERSION: '0.1.2' });
    assert.equal(JSON.parse(read('package.json')).dependencies[name], '^0.1.2');
  }
});

test('does not create a second uploader and keeps existing browser preferences', async t => {
  for (const manager of ['npm', 'pnpm', 'yarn', 'bun']) {
    const { run, read, write } = app(t, { ...legacy, scripts: { build: 'next build' } });
    const original = 'module.exports = { productionBrowserSourceMaps: false };';
    write('next.config.js', original);
    const cmd = 'upgrade --no-install --sourcemaps --package-manager ' + manager;
    await run(cmd);
    assert.match(await run(cmd), /No changes needed/);
    const scripts = JSON.parse(read('package.json')).scripts;
    assert.equal((JSON.stringify(scripts).match(/errtap-upload-sourcemaps/g) || []).length, 1);
    assert.ok(scripts[manager === 'npm' ? 'postbuild' : 'build'].endsWith('errtap-upload-sourcemaps'));
    assert.equal(read('next.config.js'), original);
  }
  const scripts = { build: 'next build && errtap sourcemaps upload .next --delete --platform next' };
  const { run, read } = app(t, { ...legacy, scripts });
  await run('upgrade --no-install --sourcemaps');
  assert.deepEqual(JSON.parse(read('package.json')).scripts, scripts);
});

test('complex configs, explicit opt-outs and custom hooks are preserved without executing them', async t => {
  const { run, write, read, exists } = app(t);
  const manifest = read('package.json');
  for (const source of [
    'export default async () => ({})',
    'export default { experimental: { serverSourceMaps: false } }',
    'export default { experimental: { ...custom } }',
    'export default { distDir: "custom" }',
    'require("node:fs").writeFileSync("executed","yes"); module.exports = withPlugin(config);',
  ]) {
    write('next.config.js', source);
    assert.match(await run('upgrade --sourcemaps --no-install', {}, true), /No files changed/);
    assert.equal(read('package.json'), manifest);
    assert.equal(read('next.config.js'), source);
    assert.ok(!exists('executed'));
  }
  write('package.json', manifest.replace('errtap-upload-sourcemaps && ', ''));
  await run('upgrade --sourcemaps --no-install', {}, true);
  await run('upgrade --no-sourcemaps --no-install');
  assert.equal(JSON.parse(read('package.json')).scripts.postbuild, 'node verify.js');
});

test('failed install rolls back manifest, config and package lock', async t => {
  const { run, write, read, exists } = app(t);
  const original = read('package.json');
  write('package-lock.json', 'old lock');
  write('npm', '#!/bin/sh\n[ -z "$ERRTAP_AUTH_TOKEN" ] || echo leaked > exposed\necho changed > package-lock.json\necho ran > tried\nexit 1\n', 0o755);
  assert.match(await run('upgrade --sourcemaps --install', { ERRTAP_AUTH_TOKEN: 'private' }, true), /Restored/);
  assert.ok(exists('tried') && !exists('exposed'));
  assert.equal(read('package.json'), original);
  assert.equal(read('package-lock.json'), 'old lock');
  assert.ok(!exists('next.config.mjs'));
});

test('an installer stopped by a signal rolls back instead of reporting success', async t => {
  const { run, write, read } = app(t);
  const original = read('package.json');
  write('bun.lock', 'old lock');
  write('bun', '#!/bin/sh\necho changed > bun.lock\nkill -INT $$\n', 0o755);
  assert.match(await run('upgrade --no-sourcemaps --install', {}, true), /interrupted/);
  assert.equal(read('package.json'), original);
  assert.equal(read('bun.lock'), 'old lock');
});

test('never downgrades, edits aliases, follows symlinks or guesses a missing registry release', async t => {
  const { run, write, read, cwd } = app(t);
  const original = read('package.json');
  for (const env of [{ OFFLINE: '1' }, { VERSION: '0.6.2' }, { VERSION: '0.8.0-beta.2' }]) {
    await run('upgrade --no-install', env, true);
    assert.equal(read('package.json'), original);
  }
  write('safe.js', 'module.exports = {};');
  symlinkSync('safe.js', join(cwd, 'next.config.js'));
  await run('upgrade --no-install --sourcemaps', {}, true);
  assert.equal(read('safe.js'), 'module.exports = {};');
  for (const range of ['link:../sdk', 'workspace:*', 'file:local.tgz', 'npm:my-sdk@1', '>=0.6.0 <0.7.0']) {
    const text = original.replace('^0.6.4', range);
    write('package.json', text);
    await run('upgrade --no-install', {}, true);
    assert.equal(read('package.json'), text);
  }
  write('package.json', '{}');
  assert.match(await run('upgrade', {}, true), /No direct ErrTap SDK/);
});

test('explicit install can finish a deferred upgrade and targets only the selected manager', async t => {
  const { run, write, read } = app(t);
  write('pnpm-lock.yaml', '');
  write('pnpm', '#!/bin/sh\necho "$@" > flags\n', 0o755);
  await run('upgrade --no-install');
  const result = await run('upgrade --install');
  assert.match(result, /Installed dependencies/);
  assert.equal(read('flags').trim(), 'install --ignore-scripts');
});

test('conflicting or partial CLI uploads cannot silently skip server maps', async t => {
  const { run, write, read } = app(t);
  for (const postbuild of [
    'errtap sourcemaps upload .next/static --delete',
    'errtap-upload-sourcemaps && errtap sourcemaps upload .next',
  ]) {
    const original = JSON.stringify({ ...legacy, scripts: { build: 'next build', postbuild } });
    write('package.json', original);
    await run('upgrade --no-install --sourcemaps', {}, true);
    assert.equal(read('package.json'), original);
  }
});
