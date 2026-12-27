import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, writeFile, rm, access, symlink } from 'node:fs/promises';

const script = fileURLToPath(new URL('./upload-sourcemaps.mjs', import.meta.url));
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'errtap-upload-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const add = async path => {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), JSON.stringify({ version: 3, sources: [path], mappings: '' }));
  };
  await writeFile(join(dir, 'mock.mjs'), `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    if (process.env.DENY) {
      fs.unlink = async () => { throw new Error('unlink denied'); };
      syncBuiltinESMExports();
    }
    global.fetch = async (_, {body}) => {
      const {files} = JSON.parse(body);
      if (process.env.REPLACE) await fs.writeFile('static/a.js.map', 'new build');
      console.log(JSON.stringify(files.map(f => f.filename)));
      return Response.json({ uploaded: process.env.PARTIAL ? 0 : files.length });
    };`);
  const run = overrides => promisify(execFile)(process.execPath, ['--import', './mock.mjs', script, '.'], {
    cwd: dir, env: { ERRTAP_DSN: 'https://et_local@localhost/1', ERRTAP_AUTH_TOKEN: 'test', ERRTAP_RELEASE: 'test', ...overrides },
  });
  return { dir, add, run, exists: path => access(join(dir, path)) };
}

test('same browser/server basename uses separate keys and only browser maps are removed', async t => {
  const { add, run, exists } = await fixture(t);
  await add('static/a/foo.js.map');
  await add('server/app/foo.js.map');
  assert.match((await run()).stdout, /\["foo.js","server\/app\/foo.js"\]/);
  await exists('server/app/foo.js.map');
  await assert.rejects(exists('static/a/foo.js.map'), { code: 'ENOENT' });
});

test('browser collisions across batches retain both runtime paths', async t => {
  const { add, run, exists } = await fixture(t);
  await add('static/a/foo.js.map');
  for (let i = 0; i < 51; i++) await add('static/b/' + i + '.js.map');
  await add('static/c/foo.js.map');
  const { stdout } = await run();
  assert.ok(stdout.includes('static/a/foo.js') && stdout.includes('static/c/foo.js'));
  assert.match(stdout, /uploaded 53 sourcemaps/);
  await assert.rejects(exists('static/a/foo.js.map'), { code: 'ENOENT' });
});

test('cleanup, discovery and receipt failures fail the build', async t => {
  const { add, run, exists } = await fixture(t);
  await add('static/a.js.map');
  await assert.rejects(run({ PARTIAL: 'yes' }), /Incomplete upload/);
  await exists('static/a.js.map');
  await assert.rejects(run({ DENY: 'yes' }), /unlink denied/);
  await assert.rejects(run({ DENY: 'yes', ERRTAP_AUTH_TOKEN: '' }), /unlink denied/);
  await add('server');
  await assert.rejects(run(), /ENOTDIR/);
});

test('does not follow build root links or delete replacements made during upload', async t => {
  const { dir, add, run, exists } = await fixture(t);
  await add('static/a.js.map');
  await assert.rejects(run({ REPLACE: 'yes' }), /changed during upload/);
  await exists('static/a.js.map');
  await symlink(join(dir, 'static'), join(dir, 'server'), 'dir');
  await assert.rejects(run(), /Unexpected symlink/);
});
