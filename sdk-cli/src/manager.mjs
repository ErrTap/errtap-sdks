import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { prerelease, valid } from 'semver';
import { dim, interactive, item, spin } from './terminal.mjs';

const locks = {
  npm: ['package-lock.json', 'npm-shrinkwrap.json'],
  pnpm: ['pnpm-lock.yaml', 'pnpm-workspace.yaml'],
  yarn: ['yarn.lock', '.yarnrc.yml'],
  bun: ['bun.lock', 'bun.lockb'],
};
export const managers = Object.keys(locks);

export function detectManager(pkg, dir = process.cwd()) {
  for (;;) {
    const declared = pkg.packageManager?.split('@')[0];
    if (declared && managers.includes(declared)) return declared;
    const found = managers.filter(name => locks[name].some(file => existsSync(join(dir, file))));
    if (declared || found.length > 1) {
      throw new Error('Cannot determine the package manager. Choose --package-manager npm, pnpm, yarn or bun.');
    }
    if (found.length) return found[0];
    if (dirname(dir) === dir || existsSync(join(dir, '.git'))) break;
    dir = dirname(dir);
    const path = join(dir, 'package.json');
    pkg = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  }
  const runner = process.env.npm_config_user_agent?.split('/')[0];
  return managers.includes(runner) ? runner : 'npm';
}

// Use the installed binary when the app has one, otherwise the matching launcher.
export function launcher(manager, deps = {}) {
  if (deps['@errtap/cli']) return { npm: 'npx errtap', pnpm: 'pnpm exec errtap', yarn: 'yarn errtap', bun: 'bun run errtap' }[manager];
  return { pnpm: 'pnpm --package=@errtap/cli@latest dlx errtap', bun: 'bunx --package @errtap/cli@latest errtap' }[manager] ?? 'npx @errtap/cli@latest';
}

export async function latest(name) {
  try {
    const response = await fetch('https://registry.npmjs.org/' + encodeURIComponent(name) + '/latest', {
      redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (response.ok) {
      const data = await response.json();
      if (data.name === name && typeof data.version === 'string' && valid(data.version) === data.version && !prerelease(data.version)) return data.version;
    }
  } catch { /* Fail before preparing or writing any changes. */ }
  throw new Error('Could not verify the latest stable release of ' + name + ' on npm. No files changed.');
}

export async function install(manager) {
  const env = { ...process.env };
  delete env.ERRTAP_AUTH_TOKEN;
  const shell = process.platform === 'win32';
  const flags = ['--ignore-scripts'];
  if (manager === 'npm') flags.push('--no-fund', '--no-audit');
  if (manager === 'yarn' && !/^1\./.test(execFileSync(manager, ['--version'], { env, encoding: 'utf8', shell }).trim())) {
    flags[0] = '--mode=skip-build';
  }
  const started = Date.now();
  // Show progress in a terminal and keep the installer's full output in CI logs.
  await spin('Installing with ' + manager, detail => new Promise((resolve, reject) => {
    const child = spawn(manager, ['install', ...flags], { env, shell, stdio: interactive ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream?.setEncoding('utf8').on('data', text => {
      log = (log + text).slice(-20000);
      detail(text.trim().split('\n').at(-1));
    });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) return resolve(); // null means a signal stopped it
      if (log) console.error(stripVTControlCharacters(log).trim().split('\n').slice(-20).join('\n'));
      reject(new Error(manager + ' install ' + (code === null ? 'was interrupted.' : 'exited with code ' + code + '.')));
    });
  }));
  if (interactive) item('ok', 'Installed with ' + manager + dim('  ' + ((Date.now() - started) / 1000).toFixed(1) + 's'));
}

// Include a parent workspace's lockfile as well as any new local one on rollback.
export function lockfiles(manager) {
  const names = locks[manager].filter(name => !['.yarnrc.yml', 'pnpm-workspace.yaml'].includes(name));
  const result = [...names];
  let dir = process.cwd();
  while (dirname(dir) !== dir && !existsSync(join(dir, '.git'))) {
    dir = dirname(dir);
    const paths = names.map(name => join(dir, name));
    if (paths.some(existsSync)) return result.concat(paths);
  }
  return result;
}
