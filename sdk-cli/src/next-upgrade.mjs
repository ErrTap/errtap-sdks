import { parse } from '@babel/parser';
import { existsSync } from 'node:fs';
import { minVersion } from 'semver';
import { findUploaders } from './project.mjs';
import { problem } from './terminal.mjs';

function manual(reason) {
  throw Object.assign(problem(reason + ' No files changed.',
    'Update only the SDK with upgrade --no-sourcemaps.',
    'With Webpack, set experimental.serverSourceMaps to true.',
    'Run errtap-upload-sourcemaps once after next build.'), { manual: reason });
}

// Read syntax only. Running a config would execute application code during a preview.
function nextObject(source, path) {
  let body;
  try {
    body = parse(source, { sourceType: 'unambiguous', plugins: ['typescript'] }).program.body;
  } catch {
    manual('Cannot parse ' + path + '.');
  }
  const exports = body.flatMap(statement => {
    if (statement.type === 'ExportDefaultDeclaration') return [statement.declaration];
    const assign = statement.expression;
    if (assign?.type === 'AssignmentExpression' && assign.operator === '=' &&
        source.slice(assign.left.start, assign.left.end) === 'module.exports') return [assign.right];
    return [];
  });
  if (exports.length !== 1) manual('Review the exports in ' + path + '.');
  let value = exports[0];
  if (value.type === 'Identifier') {
    const declarations = body.filter(s => s.kind === 'const').flatMap(s => s.declarations);
    value = declarations.find(d => d.id.name === value.name)?.init;
  }
  while (['TSAsExpression', 'TSSatisfiesExpression'].includes(value?.type)) value = value.expression;
  return value;
}

function property(obj, name, path) {
  if (obj?.type !== 'ObjectExpression' || obj.properties.some(p => p.computed || p.type === 'SpreadElement')) {
    manual('Review dynamic settings in ' + path + '.');
  }
  const entries = obj.properties.filter(p => (p.key.name ?? p.key.value) === name);
  if (entries.length > 1 || (entries.length && entries[0].type !== 'ObjectProperty')) {
    manual('Review ' + name + ' in ' + path + '.');
  }
  return entries[0]?.value;
}

function enableServerMaps(source, config, experimental) {
  const offset = (experimental || config).start + 1;
  const text = experimental ? 'serverSourceMaps: true' : 'experimental: { serverSourceMaps: true }';
  const indent = source.slice(offset).match(/^(\r?\n[ \t]+)/)?.[1] || ' ';
  return source.slice(0, offset) + indent + text + ',' + source.slice(offset);
}

export function planServerMaps(pkg, manager, snapshot, changes) {
  const scripts = pkg.scripts || {};
  const build = scripts.build || '';
  const deps = { ...pkg.devDependencies, ...pkg.dependencies };
  const hooks = findUploaders(scripts);
  if (hooks.length > 1) manual('Multiple source map upload scripts detected.');
  const custom = hooks[0]?.file;
  const hook = hooks[0]?.script;
  if (hook && !custom && /\berrtap\s+sourcemaps\s+upload\b/.test(scripts[hook]) &&
      !/\berrtap\s+sourcemaps\s+upload\s+['"]?(?:\.\/)?\.next\/?['"]?(?:\s|$)/.test(scripts[hook])) {
    manual('The existing CLI upload does not target the full .next directory.');
  }
  if (!hook && (!/^\s*next\s+build(?:\s+--(?:webpack|turbopack|turbo))*\s*$/.test(build) ||
      scripts.postbuild || deps['@errtap/react-native'])) {
    manual('Preserving custom build scripts. Check for an existing CI uploader.');
  }

  const webpack = usesWebpack(deps.next, build);
  if (webpack == null) manual('Cannot determine the Next.js compiler.');
  const configs = ['js', 'mjs', 'ts', 'cjs', 'mts', 'cts'].map(ext => 'next.config.' + ext).filter(existsSync);
  if (configs.length > 1) manual('Multiple Next.js configs found.');
  const path = configs[0] || 'next.config.mjs';
  // A custom uploader owns its paths, and Turbopack generates server maps without a setting.
  if (custom && !webpack) {
    // Nothing in the config needs to change.
  } else if (configs.length) {
    const source = snapshot(path);
    const config = nextObject(source, path);
    const dist = property(config, 'distDir', path);
    if (dist && dist.value !== '.next') manual('Custom distDir detected.');
    const experimental = property(config, 'experimental', path);
    const flag = experimental && property(experimental, 'serverSourceMaps', path);
    if (flag && !(flag.type === 'BooleanLiteral' && flag.value)) manual('Preserving explicit serverSourceMaps in ' + path + '.');
    if (webpack && !flag) changes.set(path, enableServerMaps(source, config, experimental));
  } else if (webpack) {
    snapshot(path);
    changes.set(path, 'export default { experimental: { serverSourceMaps: true } };\n');
  }

  const notes = [];
  if (hook) {
    notes.push(['ok', 'Keeping existing upload script: ' + (custom ? custom + ' (' + hook + ').' : hook + '.')]);
    if (hook !== 'build' && !(hook === 'postbuild' && ['npm', 'bun'].includes(manager))) {
      notes.push(['info', 'Verify your build pipeline runs ' + hook + ' after compilation.']);
    }
  } else {
    // The SDK binary supports server-only builds and leaves browser map settings untouched.
    if (manager === 'npm') scripts.postbuild = 'errtap-upload-sourcemaps';
    else scripts.build += ' && errtap-upload-sourcemaps';
    notes.push(['add', 'Adding the Next.js SDK uploader to ' + (manager === 'npm' ? 'postbuild' : 'build') + '.']);
  }
  notes.push(['info', webpack ? 'Webpack needs experimental.serverSourceMaps: true.' : 'Turbopack generates server maps by default.']);
  if (!hook) notes.push(['info', 'Keep ERRTAP_AUTH_TOKEN in CI, and use one release for server, browser and upload.']);
  return notes;
}

export function usesWebpack(version, build) {
  if (/--webpack\b/.test(build)) return true;
  if (/--turbo(?:pack)?\b/.test(build)) return false;
  try {
    const major = version && minVersion(version)?.major;
    if (major) return major < 16;
  } catch { /* Workspace aliases may not identify the compiler. */ }
}
