import { inspect } from './project.mjs';
import { showStatus } from './checks.mjs';
import { intro, ui } from './terminal.mjs';

/** What "errtap" opens in a terminal. Resolves to the arguments of the chosen command. */
export async function home() {
  const state = inspect();
  const { app, access } = state;
  intro(app.name ?? 'No app in this directory', true);
  if (app.name || app.manager) showStatus(state);
  const ready = app.sdks.length > 0;
  return ui.select('What would you like to do?', [
    ...(ready ? [] : [{ value: ['init'], label: 'Set up this app', hint: 'install, connect and configure' }]),
    ...(access.dsn ? [
      { value: ['doctor'], label: 'Check everything', hint: 'SDK, credentials and source maps' },
      { value: ['test'], label: 'Send a test error', hint: 'confirm events arrive' },
    ] : []),
    ...(ready ? [
      { value: ['upgrade'], label: 'Upgrade SDKs', hint: 'preview before anything changes' },
      { value: ['login'], label: access.dsn ? 'Connect another project' : 'Connect a project', hint: 'approve in your browser' },
    ] : []),
    { value: ['open'], label: 'Open the dashboard', hint: '' },
    { value: ['help'], label: 'Show all commands', hint: '' },
  ]);
}
