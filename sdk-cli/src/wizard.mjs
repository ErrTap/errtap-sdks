import { dim, item, step } from './terminal.mjs';
import { listChanges, showDiff } from './diff.mjs';
import { destination } from './connection.mjs';
import { labels } from './project.mjs';

export async function wizard(options, detected, pkg, local, ui) {
  const platforms = Object.keys(labels);
  if (!options.platform) {
    const choices = detected ? [detected, ...platforms.filter(p => p !== detected)] : platforms;
    options.platform = await ui.select('Which framework does this app use?', choices.map(value => ({
      value, label: labels[value], hint: value === detected ? 'detected' : '',
    })));
  }
  const platform = options.platform;
  if (!options.login && ['next', 'vite'].includes(platform) && options.sourcemaps === undefined && pkg.scripts?.build) {
    options.sourcemaps = await ui.confirm('Upload source maps after each build?', true,
      'Stack traces then show your original code. Maps can include that source, and only your project can read them.');
  }
  const key = { next: 'NEXT_PUBLIC_', vite: 'VITE_', expo: 'EXPO_PUBLIC_', node: '' }[platform] + 'ERRTAP_DSN';
  const current = local[key];
  const configured = process.env[key] || current || process.env.ERRTAP_DSN;
  if (!options.dsn && !options.browser) {
    const access = await ui.select('How should this app connect to ErrTap?', [
      ...(configured ? [{ value: 'current', label: 'Use the configured DSN', hint: 'already set for this app' }] : []),
      { value: 'browser', label: 'Sign in with your browser', hint: 'pick a project and approve' },
      { value: 'paste', label: 'Paste a project DSN', hint: 'Project settings → Client keys' },
    ]);
    if (access === 'browser') options.browser = true;
    else options.dsn = access === 'current' ? configured
      : await ui.text('Paste your public project DSN', 'https://et_…@api.errtap.com/42', dsn => destination({ dsn }));
  }
  if (current && (options.browser || (options.dsn && current !== options.dsn)) && !options.replace) {
    options.replace = await ui.confirm('Replace ' + key + ' in .env.local?', false, 'This app is already connected to a project.');
    if (!options.replace) return false;
  }
  if (!options.login && options.install === undefined) {
    options.install = await ui.confirm('Install dependencies with ' + options.packageManager + '?', true, 'Package lifecycle scripts stay disabled.');
  }
  return true;
}

/** List the planned edits, then apply, inspect or cancel. DSN values are never part of a preview. */
export async function confirmPlan({ changes, originals, env }, options, ui) {
  step(options.dryRun ? 'Preview' : 'Review changes');
  listChanges(changes, originals, options.dryRun ? 'Would update ' : '');
  if (env) item('edit', (options.dryRun ? 'Would update ' : '') + '.env.local  ' + dim(env));
  if (options.browser) item('info', dim('Browser approval' + (options.sourcemaps ? ' · saves a map-only credential outside the app' : ' · public DSN only')));
  if (options.install) item('info', dim(options.dryRun ? 'Would run ' + options.packageManager + ' install' : options.packageManager + ' install · lifecycle scripts disabled'));
  // A diff can quote application source, so keep it out of CI logs.
  if (options.dryRun) {
    if (process.stdout.isTTY) showDiff(changes, originals);
    return true;
  }
  for (let seen = false; ui;) {
    const answer = await ui.select('Apply these changes?', [
      { value: 'apply', label: 'Apply', hint: '' },
      ...(changes.size && !seen ? [{ value: 'diff', label: 'View diff', hint: 'see every edited line' }] : []),
      { value: 'cancel', label: 'Cancel', hint: 'leave the app as it is' },
    ]);
    if (answer !== 'diff') return answer === 'apply';
    showDiff(changes, originals);
    seen = true;
  }
  return true;
}
