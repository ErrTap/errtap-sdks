import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SDK = fileURLToPath(new URL('./index.js', import.meta.url));

// an ingest server that accepts the connection and never answers
async function hangingServer() {
  const server = createServer(() => {});
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server;
}

function runChild(body, { port, flags = [] }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [...flags, '--input-type=module', '-e', `
      import { init } from ${JSON.stringify(SDK)};
      init({ dsn: 'et_test', endpoint: 'http://127.0.0.1:${port}/ingest/error' });
      ${body}
    `]);
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    child.on('exit', (code) => resolve({ code, stderr, ms: Date.now() - started }));
  });
}

test('an uncaught exception prints, reports, and exits 1 within the flush budget', async () => {
  const server = await hangingServer();
  try {
    const { code, stderr, ms } = await runChild(`setTimeout(() => { throw new Error('boom uncaught') })`, {
      port: server.address().port,
    });
    assert.equal(code, 1);
    assert.match(stderr, /boom uncaught/);
    assert.ok(ms < 6000, `exited after ${ms}ms, expected ~2s rather than a full retry cycle`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('an unhandled rejection is fatal, as it is in Node without the SDK', async () => {
  const server = await hangingServer();
  try {
    const { code, stderr } = await runChild(`Promise.reject(new Error('boom rejection'))`, { port: server.address().port });
    assert.equal(code, 1);
    assert.match(stderr, /boom rejection/);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('--unhandled-rejections=warn keeps the process alive', async () => {
  const server = await hangingServer();
  try {
    const { code } = await runChild(`Promise.reject(new Error('boom warn')); setTimeout(() => process.exit(0), 200)`, {
      port: server.address().port,
      flags: ['--unhandled-rejections=warn'],
    });
    assert.equal(code, 0);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('a crash is reported ahead of a stuck offline queue', async () => {
  const got = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      const { message } = JSON.parse(body);
      res.statusCode = message === 'CRASH' ? 202 : 503;
      if (message === 'CRASH') got.push(message);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { port } = server.address();
    const { code } = await runChild(`
      init({ dsn: 'et_test', endpoint: 'http://127.0.0.1:${port}/ingest/error', bufferOffline: true });
      const { captureException } = await import(${JSON.stringify(SDK)});
      await captureException(new Error('old'));
      void captureException(new Error('older'));
      setTimeout(() => { throw new Error('CRASH'); }, 50);
    `, { port });
    assert.equal(code, 1);
    assert.deepEqual(got, ['CRASH']);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('a saturated error transport keeps one slot for the crash', async () => {
  const { code, stderr } = await runChild(`
    const { captureMessage } = await import(${JSON.stringify(SDK)});
    let normal = 0;
    globalThis.fetch = async (_, request) => {
      if (JSON.parse(request.body).message === 'CRASH') {
        console.error('sent fatal after ' + normal);
        return { ok: true, status: 202 };
      }
      normal++;
      return new Promise(() => {});
    };
    for (let i = 0; i < 100; i++) void captureMessage(String(i));
    setTimeout(() => { throw Error('CRASH'); }, 0);
  `, { port: 12345 });
  assert.equal(code, 1);
  assert.match(stderr, /sent fatal after 99/);
});
