const color = process.stdout.isTTY && !('NO_COLOR' in process.env) && process.env.TERM !== 'dumb';
const paint = (code, text) => color ? '\x1b[' + code + 'm' + text + '\x1b[0m' : text;
export const pink = text => paint('1;38;2;255;79;150', text);
const dim = text => paint('2', text);
const bold = text => paint('1', text);

export const heading = [
  pink('     ╭───╮'),
  pink('  ━━━┥ ✳ │') + '   ' + bold('ErrTap') + '  ' + dim(' /  CLI'),
  pink('   ━ ╰───╲'),
].join('\n');

const labels = { next: 'Next.js', vite: 'Vite', expo: 'Expo', node: 'Node.js' };
const platforms = Object.keys(labels);

export function askYes(ask) {
  return async (question, on) => {
    for (;;) {
      const value = (await ask('  ' + question + dim(on ? ' [Y/n] ' : ' [y/N] '))).trim().toLowerCase();
      if (!value) return on;
      if (['y', 'yes', 'n', 'no'].includes(value)) return value.startsWith('y');
    }
  };
}

export async function wizard(options, detected, pkg, local, ask) {
  console.log(heading + '\n');
  const yes = askYes(ask);
  console.log(pink('  01') + '  ' + bold('Application'));
  if (!options.platform) {
    const choices = detected ? [detected, ...platforms.filter(p => p !== detected)] : platforms;
    for (const [i, key] of choices.entries()) {
      console.log('      ' + pink(i + 1) + '  ' + labels[key] + (key === detected ? dim('  ·  detected') : ''));
    }
    while (!options.platform) {
      const answer = (await ask('  Select a framework' + dim(detected ? ' [1] ' : ' [1–4] '))).trim();
      options.platform = !answer ? detected : choices[Number(answer) - 1];
    }
  }
  const platform = options.platform;
  console.log('  ' + pink('✓') + ' ' + labels[platform]);
  if (!options.login && ['next', 'vite'].includes(platform) && options.sourcemaps === undefined && pkg.scripts?.build) {
    options.sourcemaps = await yes('Upload source maps after each build?', true);
  }
  if (!options.login && options.install === undefined) {
    options.install = await yes('Install dependencies with ' + options.packageManager + '?', true);
  }
  console.log('\n' + pink('  02') + '  ' + bold('Project access'));
  const key = { next: 'NEXT_PUBLIC_', vite: 'VITE_', expo: 'EXPO_PUBLIC_', node: '' }[platform] + 'ERRTAP_DSN';
  const current = local[key];
  if (!options.dsn && !options.browser) {
    if ((current || process.env[key] || process.env.ERRTAP_DSN) && await yes('Use the configured DSN?', true)) {
      options.dsn = process.env[key] || current || process.env.ERRTAP_DSN;
    } else if (await yes('Sign in through your browser?', true)) {
      options.browser = true;
    } else {
      options.dsn = (await ask('  Paste your public project DSN  ')).trim();
      if (!options.dsn) throw new Error('A project DSN is required.');
    }
  }
  if (current && (options.browser || (options.dsn && current !== options.dsn)) && !options.replace) {
    options.replace = await yes('Allow replacing ' + key + ' in .env.local?', false);
    if (!options.replace) return false;
  }
  return true;
}

export async function confirmPlan(files, options, ask) {
  console.log('\n' + pink(options.upgrade ? '  02' : '  03') + '  ' + bold('Review changes'));
  for (const file of files) console.log('      ' + pink('›') + ' ' + file);
  if (options.browser) console.log('      ' + dim('Browser approval' + (options.sourcemaps ? ' · local map credential' : ' · public DSN only')));
  if (options.install) console.log('      ' + dim(options.packageManager + ' install · lifecycle scripts disabled'));
  if (options.dryRun) return true;
  return /^(y|yes)?$/i.test((await ask('\n  Apply these changes?' + dim(' [Y/n] '))).trim());
}
