import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { destination, saveCredential } from './connection.mjs';
import { pink } from './terminal.mjs';

function launch(url) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32.exe' : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => console.log('Open the address above in your browser.'));
  child.unref();
}

function origin(value) {
  const url = URL.parse(value);
  if (!url || url.username || url.password || (url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
    throw new Error('Use HTTPS or a loopback address for CLI pairing.');
  }
  return url.origin;
}

export async function pair({ platform, sourcemaps, open }) {
  const host = origin(process.env.ERRTAP_ENDPOINT || 'https://api.errtap.com');
  if (host !== 'https://api.errtap.com' && !process.env.ERRTAP_APP_URL) {
    throw new Error('Set ERRTAP_APP_URL to the dashboard origin for this self-hosted API.');
  }
  const url = origin(process.env.ERRTAP_APP_URL || 'https://app.errtap.com') + '/cli';
  async function request(route, body) {
    const response = await fetch(host + '/auth/cli/' + route, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (response.status === 410) throw new Error('Pairing expired. Run the command again.');
    if (!response.ok) throw new Error('Pairing failed (HTTP ' + response.status + '). Check your API and project access.');
    return response.json();
  }
  const { code, device } = await request('start', { platform, maps: Boolean(sourcemaps) });
  if (!/^[A-Z2-9]{8}$/.test(code) || !/^[a-f0-9]{64}$/.test(device)) throw new Error('Invalid pairing response.');
  console.log('\n  Open %s and enter the code below.\n\n    %s    ·    expires in 10 minutes\n', url, pink(code.slice(0, 4) + '-' + code.slice(4)));
  if (open !== false) launch(url);
  console.log('  Waiting for you to approve a project…');
  const end = Date.now() + 600000;
  while (Date.now() < end) {
    await delay(2000);
    const data = await request('poll', { code, device });
    if (data.state === 'pending') continue;
    if (data.state === 'denied') throw new Error('Connection declined. No files changed.');
    if (data.state !== 'approved' || destination(data).origin !== host) throw new Error('Unexpected project destination.');
    if (sourcemaps) saveCredential(data.dsn, data.token);
    return data.dsn;
  }
  throw new Error('Pairing expired. Run the command again.');
}
