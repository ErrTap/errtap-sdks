import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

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

export function install(manager) {
  const env = { ...process.env };
  delete env.ERRTAP_AUTH_TOKEN;
  const run = (args, stdio) => execFileSync(manager, args, {
    stdio, env, encoding: 'utf8', shell: process.platform === 'win32',
  });
  const flags = ['--ignore-scripts'];
  if (manager === 'npm') flags.push('--no-fund', '--no-audit');
  if (manager === 'yarn' && !/^1\./.test(run(['--version'], 'pipe').trim())) {
    flags[0] = '--mode=skip-build';
  }
  run(['install', ...flags], 'inherit');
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
