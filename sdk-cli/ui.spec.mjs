import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { diffLines } from './src/diff.mjs';
import { fit, wrap } from './src/terminal.mjs';

const cli = fileURLToPath(new URL('./src/cli.mjs', import.meta.url));

async function app(t, files = {}) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'errtap-ui-')));
  const calls = [];
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    calls.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(data) });
    res.setHeader('content-type', 'application/json');
    res.end(req.url === '/ingest/error' ? '{"accepted":true}' : '{"project":42,"maps":3}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); rmSync(cwd, { recursive: true, force: true }); });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  }
  const origin = 'http://127.0.0.1:' + server.address().port;
  const dsn = origin.replace('//', '//et_client@') + '/42';
  const run = (args, env = {}) => new Promise(resolve => {
    execFile(process.execPath, [cli, ...args.split(' ')], { cwd, env: { HOME: cwd, PATH: process.env.PATH, ...env } },
      (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, all: stdout + stderr }));
  });
  return { cwd, run, calls, origin, dsn };
}

test('diffs keep separate edits apart and lines fit any terminal', () => {
  assert.deepEqual(diffLines('a\r\nb\r\nc\r\nd\r\n', 'a\nB\nc\nD\ne\n').map(([sign, text]) => sign + text),
    [' a', '-b', '+B', ' c', '-d', '+D', '+e']);
  assert.deepEqual(diffLines('', 'x\n'), [['+', 'x']]);
  assert.deepEqual(diffLines('same\n', 'same\n'), [[' ', 'same']]);
  assert.equal(fit('\x1b[1mabcdef\x1b[22m', 4), '\x1b[1mabc\x1b[22m…');
  assert.deepEqual(wrap('one two three', 7), ['one two', 'three']);
  assert.deepEqual(wrap('unbreakable a', 4), ['unbreakable', 'a']);
});

test('a custom uploader script is recognized, kept and never executed', async t => {
  const { findUploaders } = await import('./src/project.mjs');
  const { planServerMaps } = await import('./src/next-upgrade.mjs');
  const { cwd } = await app(t, {
    'scripts/maps.mjs': 'throw new Error("executed"); ["node_modules/@errtap/next/upload-sourcemaps.mjs"]',
    'scripts/other.mjs': 'console.log("unrelated")',
    'next.config.ts': 'export default withPlugins(config);',
  });
  const before = process.cwd();
  process.chdir(cwd);
  t.after(() => process.chdir(before));
  const scripts = { maps: 'node scripts/maps.mjs', build: 'next build', postbuild: 'node --no-warnings scripts/maps.mjs' };
  assert.deepEqual(findUploaders(scripts).map(({ script, file }) => [script, file]), [['postbuild', 'scripts/maps.mjs']]);
  assert.deepEqual(findUploaders({ postbuild: 'node scripts/other.mjs', x: 'node ../outside.mjs', y: 'node gone.js' }), []);
  const pkg = { scripts: { ...scripts }, dependencies: { next: '16.4.6' } }, changes = new Map();
  const notes = planServerMaps(pkg, 'bun', () => assert.fail('no config edit needed'), changes);
  assert.match(notes[0][1], /scripts\/maps\.mjs \(postbuild\)/);
  assert.equal(changes.size, 0);
  assert.deepEqual(pkg.scripts, scripts);
  // Webpack still needs a setting, which this config does not allow us to add safely.
  pkg.scripts.build = 'next build --webpack';
  assert.throws(() => planServerMaps(pkg, 'bun', path => readFileSync(path, 'utf8'), changes), /No files changed/);
});

test('status and doctor report machine-readable results without key material', async t => {
  const { run, calls, dsn, origin } = await app(t, { 'package.json': '{"name":"shop","dependencies":{"next":"16"}}' });
  const env = { ERRTAP_DSN: dsn, ERRTAP_AUTH_TOKEN: 'etu_private', ERRTAP_ENDPOINT: origin };
  const status = await run('status --json', env);
  const { app: found, access } = JSON.parse(status.stdout);
  assert.deepEqual([found.platform, access.project, access.uploadToken], ['next', 42, 'environment']);
  assert.equal(calls.length, 0);
  const doctor = await run('doctor --json --release v1', env);
  assert.equal(doctor.code, 0, doctor.all);
  assert.ok(JSON.parse(doctor.stdout).checks.some(check => check.name === 'Maps' && check.status === 'ok'));
  const exposed = await run('doctor --json', { ...env, NEXT_PUBLIC_TOKEN: 'etu_private' });
  assert.equal(exposed.code, 1);
  assert.match(JSON.parse(exposed.stdout).checks.find(check => check.name === 'Secret').detail, /NEXT_PUBLIC_TOKEN/);
  for (const { all } of [status, doctor, exposed]) assert.doesNotMatch(all, /et_client|etu_private/);
  const missing = await run('doctor --json');
  assert.equal(missing.code, 1);
  assert.equal(JSON.parse(missing.stdout).ok, false);
});

test('the test error is labelled, grouped and sent with the public key only', async t => {
  const { run, calls, dsn } = await app(t);
  const result = await run('test --environment staging', { ERRTAP_DSN: dsn, ERRTAP_AUTH_TOKEN: 'etu_private' });
  assert.equal(result.code, 0, result.all);
  assert.deepEqual(calls.map(call => [call.path, call.auth]), [['/ingest/check', 'DSN et_client'], ['/ingest/error', 'DSN et_client']]);
  const { fingerprint, environment, type } = calls[1].body;
  assert.deepEqual([fingerprint, environment, type], ['errtap-cli-test', 'staging', 'ErrTapTestError']);
});

test('logout removes only the credential for this app and DSN', async t => {
  const { run, cwd, dsn } = await app(t, { '.env.local': '' });
  const id = value => join(cwd, '.errtap', createHash('sha256').update(JSON.stringify([cwd, value])).digest('hex'));
  mkdirSync(join(cwd, '.errtap'));
  for (const value of [dsn, 'other']) writeFileSync(id(value), 'etm_' + 'a'.repeat(48));
  assert.match((await run('logout', { ERRTAP_DSN: dsn })).all, /Removed the upload credential/);
  assert.ok(!existsSync(id(dsn)) && existsSync(id('other')));
  assert.match((await run('logout', { ERRTAP_DSN: dsn })).all, /No upload credential/);
});

test('piped output is plain and mistakes suggest the right command', async t => {
  const { run } = await app(t);
  for (const args of ['--help', 'status', 'docter']) assert.doesNotMatch((await run(args)).all, /\x1b|│/);
  const typo = await run('docter');
  assert.equal(typo.code, 1);
  assert.match(typo.all, /Did you mean doctor/);
});
