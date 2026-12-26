import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { destination, saveCredential } from './connection.mjs';
import { bold, dim, item, line, pink, spin, step } from './terminal.mjs';

export function launch(url) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32.exe' : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => item('warn', 'Could not open a browser. Open ' + url));
  child.unref();
}

export function origin(value) {
  const url = URL.parse(value);
  if (!url || url.username || url.password || (url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
    throw new Error('Use HTTPS or a loopback address for CLI pairing.');
  }
  return url.origin;
}

/** Dashboard for the configured API. */
export function dashboard() {
  const host = origin(process.env.ERRTAP_ENDPOINT || 'https://api.errtap.com');
  if (host !== 'https://api.errtap.com' && !process.env.ERRTAP_APP_URL) {
    throw new Error('Set ERRTAP_APP_URL to the dashboard origin for this self-hosted API.');
  }
  return { host, app: origin(process.env.ERRTAP_APP_URL || 'https://app.errtap.com') };
}

export async function pair({ platform, sourcemaps, open }) {
  const { host, app } = dashboard();
  const url = app + '/cli';
  async function request(route, body) {
    const response = await fetch(host + '/auth/cli/' + route, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).catch(() => { throw Object.assign(new Error('Could not reach ' + host + '. Check the network and try again.'), { offline: true }); });
    if (response.status === 410) throw new Error('Pairing expired. Run the command again.');
    if (!response.ok) throw new Error('Pairing failed (HTTP ' + response.status + '). Check your API and project access.');
    return response.json();
  }
  const { code, device } = await request('start', { platform, maps: Boolean(sourcemaps) });
  if (!/^[A-Z2-9]{8}$/.test(code) || !/^[a-f0-9]{64}$/.test(device)) throw new Error('Invalid pairing response.');
  const shown = '   ' + code.slice(0, 4) + '-' + code.slice(4) + '   ';
  step('Approve this connection in your browser');
  line(dim('╭' + '─'.repeat(shown.length) + '╮'));
  line(dim('│') + bold(pink(shown)) + dim('│'));
  line(dim('╰' + '─'.repeat(shown.length) + '╯'));
  line('Enter the code at ' + bold(url));
  if (open !== false) launch(url);
  return spin('Waiting for approval', async detail => {
    const end = Date.now() + 600000;
    while (Date.now() < end) {
      const left = Math.round((end - Date.now()) / 1000);
      detail('code expires in ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0'));
      await delay(2000);
      let data;
      try { data = await request('poll', { code, device }); }
      catch (error) { if (error.offline) continue; throw error; }
      if (data.state === 'pending') continue;
      if (data.state === 'denied') throw new Error('Connection declined. No files changed.');
      if (data.state !== 'approved' || destination(data).origin !== host) throw new Error('Unexpected project destination.');
      if (sourcemaps) saveCredential(data.dsn, data.token);
      return data.dsn;
    }
    throw new Error('Pairing expired. Run the command again.');
  }).then(dsn => { item('ok', 'Project ' + destination({ dsn }).number + ' approved'); return dsn; });
}
