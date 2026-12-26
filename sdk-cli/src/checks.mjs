import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { gt, minVersion } from 'semver';
import { configuration, connect, removeCredential } from './connection.mjs';
import { describe, exposedTokens, inspect } from './project.mjs';
import { latest } from './manager.mjs';
import { dashboard } from './pair.mjs';
import { bold, Cancelled, dim, intro, item, line, outro, problem, spin, step, table } from './terminal.mjs';

const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

function ignored(file) {
  try {
    execFileSync('git', ['check-ignore', '-q', file], { stdio: 'ignore' });
    return true;
  } catch (error) {
    return error.status !== 1; // 1 means tracked or trackable, anything else means no repository
  }
}

function appChecks({ app }, releases) {
  if (!app.name && !app.platform) return [];
  const list = [[app.platform ? 'ok' : 'info', 'Framework', describe(app)]];
  if (!app.sdks.length) list.push(['warn', 'SDK', 'No ErrTap SDK in package.json', app.launcher + ' init']);
  app.sdks.forEach(({ name, range, installed }, i) => {
    let current = installed;
    try { current ??= minVersion(range)?.version; } catch { /* workspace or custom source */ }
    if (current && releases[i] && gt(releases[i], current)) list.push(['warn', 'SDK', name + ' ' + current + ' → ' + releases[i], app.launcher + ' upgrade']);
    else list.push([installed ? 'ok' : 'warn', 'SDK', name + ' ' + (installed ?? range + ' is not installed'), installed ? undefined : (app.manager ?? 'npm') + ' install']);
  });
  if (existsSync('.env.local') && !ignored('.env.local')) list.push(['warn', 'Git', '.env.local is not ignored', 'Add .env.local to .gitignore']);
  if (app.uploaders.length) list.push(['ok', 'Uploader', app.uploaders.map(u => u.file ? u.file + ' (' + u.script + ')' : u.script + ' script').join(', ')]);
  return list;
}

export async function doctor(values) {
  const { json } = values;
  if (!json) intro('Doctor');
  const checks = [];
  const add = (section, rows) => {
    if (!rows.length) return;
    if (!json) {
      step(section);
      const lines = table(rows.map(([, name, detail]) => [dim(name), detail]));
      rows.forEach(([status, , , fix], i) => { item(status, lines[i]); if (fix) line('    ' + dim('→') + ' ' + fix); });
    }
    for (const [status, name, detail, fix] of rows) checks.push({ status, name, detail, ...(fix && { fix }) });
  };
  const state = inspect(values);
  const quiet = json ? (_, task) => task() : spin;
  const releases = await quiet('Checking SDK releases', () => Promise.all(state.app.sdks.map(sdk => latest(sdk.name).catch(() => null))));
  add('Application', appChecks(state, releases));

  const remote = [];
  for (const key of exposedTokens()) remote.push(['fail', 'Secret', key + ' exposes a private upload token to the browser', 'Rename it to ERRTAP_AUTH_TOKEN, then revoke the exposed token']);
  try {
    const config = configuration({ ...values, useLocal: true });
    const { release, token } = config;
    const started = Date.now();
    const result = await quiet('Contacting ErrTap', () => connect(config, Boolean(values.release), true));
    remote.push(['ok', 'DSN', 'Verified for project ' + result.project + dim('  ' + (Date.now() - started) + ' ms')]);
    remote.push(token ? ['ok', 'Token', 'Upload token verified for the same project'] : ['info', 'Token', 'Upload token absent. Only the DSN was checked.']);
    if (release && token) {
      if (!Number.isSafeInteger(result.maps) || result.maps < 0) throw new Error('Missing map count in API response.');
      if (result.maps) remote.push(['ok', 'Maps', plural(result.maps, 'map') + ' stored for ' + release]);
      else remote.push([values.release ? 'fail' : 'warn', 'Maps', 'No maps found for ' + release, state.app.launcher + ' sourcemaps upload <build directory>']);
    }
  } catch (error) {
    const fix = error.steps?.[0] ?? (!state.access.dsn && !state.access.problem ? state.app.launcher + ' login' : undefined);
    remote.push(['fail', 'Access', error.message, fix]);
  }
  add('Project access', remote.map(([status, name, detail, fix]) => [status, name, json ? detail.replace(/\x1b\[[\d;]*m/g, '') : detail, fix]));

  const count = status => checks.filter(check => check.status === status).length;
  const failed = count('fail'), warned = count('warn');
  if (failed) process.exitCode = 1;
  if (json) return console.log(JSON.stringify({ ok: !failed, checks }, null, 2));
  outro((failed ? plural(failed, 'problem') + ' to fix' : warned ? 'Connected, with ' + plural(warned, 'suggestion') : 'All good') + '. No events sent.');
}

export function showStatus(state) {
  const { app, access } = state;
  const rows = [
    ['Framework', describe(app)],
    ['SDK', app.sdks.map(s => s.name + ' ' + (s.installed ?? s.range)).join(', ') || dim('not installed')],
    ['Project', access.problem ?? (access.dsn ? (access.project ? '#' + access.project + ' · ' : '') + new URL(access.origin).host : dim('not connected'))],
    ['Maps', (app.uploaders.map(u => u.file ?? u.script + ' script').join(', ') || dim('no upload script')) +
      dim({ environment: ' · token from environment', local: ' · paired on this machine' }[access.uploadToken] ?? '')],
    ...(access.release ? [['Release', access.release]] : []),
  ];
  for (const [i, row] of table(rows.map(([name, value]) => [dim(name), value])).entries()) {
    const missing = [!app.platform, !app.sdks.length, !access.dsn, !app.uploaders.length][i];
    item(access.problem && i === 2 ? 'warn' : missing ? 'info' : 'ok', row);
  }
}

export function status({ json }) {
  const state = inspect();
  if (json) return console.log(JSON.stringify({ app: state.app, access: state.access }, null, 2));
  intro('Status · ' + (state.app.name ?? process.cwd()));
  showStatus(state);
  outro('Local settings only. Run ' + bold(state.app.launcher + ' doctor') + ' to check them with ErrTap.');
}

const event = 'ErrTap CLI test error';
async function send(config, environment) {
  const { project, event: report } = await connect(config);
  const result = await report({
    message: event, type: 'ErrTapTestError', level: 'error', environment,
    ...(config.release && { release: config.release }), fingerprint: 'errtap-cli-test', tags: { source: 'errtap-cli', check: randomUUID().slice(0, 8) },
  });
  if (result?.accepted !== true) throw new Error('Unexpected receipt for the test error.');
  if (result.filtered) throw new Error('The project filters dropped the test error.');
  return project;
}

export async function test(values, ui) {
  const config = configuration({ ...values, useLocal: false });
  // Only the public DSN is needed to report an error.
  delete config.token;
  const environment = values.environment || 'development';
  if (!environment.trim() || environment.length > 100) throw problem('Environment must be 1–100 characters.');
  intro('Test error');
  if (ui && !values.yes && !await ui.confirm('Send one test error to ' + environment + '?', true, 'It counts towards usage and can trigger your alert rules.')) {
    return outro('Cancelled. Nothing was sent.');
  }
  const project = await spin('Sending', () => send(config, environment));
  step('Accepted');
  item('ok', 'Project ' + project + ' accepted the event for processing');
  let address = 'your ErrTap dashboard';
  try { address = dashboard().app; } catch { /* self-hosted without a dashboard address */ }
  item('info', 'Look for "' + event + '" under Issues in ' + bold(address));
  outro('This confirms delivery to ErrTap. It does not run your app’s SDK setup.');
}

/** After setup. A failed or declined test never undoes a finished installation. */
export async function offerTest(dsn, ui) {
  try {
    if (!await ui.confirm('Send a test error now?', false, 'Records one event in development and can trigger your alert rules.')) return;
    const project = await spin('Sending', () => send({ dsn }, 'development'));
    item('ok', 'Project ' + project + ' accepted "' + event + '". Look for it in Issues.');
  } catch (error) {
    if (!(error instanceof Cancelled)) item('warn', error.message);
  }
}

export function logout(values) {
  const { dsn } = configuration({ ...values });
  if (!dsn) throw problem('No project DSN found for this app.', 'Run this in the app directory, or pass --dsn.');
  intro('Log out');
  const removed = removeCredential(dsn);
  item(removed ? 'ok' : 'info', removed ? 'Removed the upload credential saved on this machine' : 'No upload credential saved for this app');
  if (removed) item('info', 'To revoke it everywhere, open Project settings → Upload tokens.');
  outro('The public DSN in .env.local is unchanged, so your app keeps reporting.');
}
