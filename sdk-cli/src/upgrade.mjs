import { lstatSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { parseExpression } from '@babel/parser';
import { gt, lt, prerelease, valid } from 'semver';
import { install, lockfiles } from './manager.mjs';
import { askYes, confirmPlan, pink } from './terminal.mjs';
import { planServerMaps } from './next-upgrade.mjs';

async function latest(name) {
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

function read(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error('Expected a regular file at ' + path);
  return readFileSync(path);
}

// Edit only the requested string values. Preserve other scripts, formatting and line endings.
function editManifest(source, pkg) {
  const root = parseExpression(source);
  const edits = [];
  for (const section of ['dependencies', 'devDependencies', 'scripts']) {
    const groups = root.properties.filter(p => p.key.value === section);
    if (!groups.length) continue;
    const group = groups[0].value;
    if (groups.length !== 1 || group.type !== 'ObjectExpression') throw new Error('Ambiguous ' + section + ' in package.json.');
    const seen = new Set();
    for (const { key, value } of group.properties) {
      const name = key.value;
      if (seen.has(name)) throw new Error('Duplicate entry in package.json ' + section + '.');
      seen.add(name);
      if (value.type === 'StringLiteral' && pkg[section][name] !== value.value) {
        edits.push({ start: value.start, end: value.end, text: JSON.stringify(pkg[section][name]) });
      }
    }
    if (section === 'scripts' && pkg.scripts.postbuild && !seen.has('postbuild')) {
      const last = group.properties.at(-1);
      const spacing = source.slice(group.start + 1, group.properties[0].start);
      edits.push({ start: last.end, end: last.end, text: ',' + spacing + '"postbuild": ' + JSON.stringify(pkg.scripts.postbuild) });
    }
  }
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    source = source.slice(0, start) + text + source.slice(end);
  }
  if (JSON.stringify(JSON.parse(source)) !== JSON.stringify(pkg)) throw new Error('Cannot safely edit package.json.');
  return source;
}

function apply(changes, originals, manager) {
  for (const [path, data] of originals) {
    const current = read(path);
    if (data === null ? current !== null : !current?.equals(data)) throw new Error(path + ' changed during review. Retry the upgrade.');
  }
  const backup = new Map();
  try {
    for (const [path, text] of changes) {
      const original = originals.get(path);
      writeFileSync(path, text, { flag: original === null ? 'wx' : 'w' });
      backup.set(path, original);
    }
    if (manager) {
      if (!backup.has('package.json')) backup.set('package.json', originals.get('package.json'));
      for (const file of lockfiles(manager)) backup.set(file, read(file));
      install(manager);
    }
  } catch (error) {
    for (const [path, data] of backup) {
      const current = read(path);
      if (data === null) {
        if (current !== null) unlinkSync(path);
      } else if (!current?.equals(data)) writeFileSync(path, data);
    }
    throw new Error('Upgrade failed. Restored edited files. Check installed dependencies before retrying. ' + error.message);
  }
}

export async function upgrade({ options, pkg, manifest, existing, ask }) {
  const originals = new Map([['package.json', Buffer.from(manifest)]]);
  const changes = new Map();
  const snapshot = path => {
    const data = read(path);
    originals.set(path, data);
    return data?.toString();
  };
  const next = existing.includes('@errtap/next');
  if (options.sourcemaps && !next) throw new Error('Automatic server map upgrades require @errtap/next.');
  const packages = existing.map(name => {
    const groups = [pkg.dependencies, pkg.devDependencies].filter(group => group && Object.hasOwn(group, name));
    const old = groups[0][name];
    const match = typeof old === 'string' && old.match(/^([~^]?)(\d+\.\d+\.\d+)$/);
    if (groups.length !== 1 || !match || !valid(match[2])) {
      throw new Error('Preserving custom or duplicate dependency ' + name + '. Update it manually. No files changed.');
    }
    return { name, group: groups[0], old, prefix: match[1], version: match[2] };
  });
  const versions = await Promise.all(existing.map(latest));
  console.log(pink('  01') + '  SDK releases · ' + options.packageManager);
  for (const [index, { name, group, old, prefix, version }] of packages.entries()) {
    const target = versions[index];
    if (gt(version, target)) throw new Error('Refusing to downgrade ' + name + '. No files changed.');
    if (name === '@errtap/next' && lt(target, '0.7.0')) throw new Error('Server maps require @errtap/next 0.7.0 or later.');
    group[name] = prefix + target;
    console.log('      ' + name + '  ' + old + (old === group[name] ? ' (current)' : ' → ' + group[name]));
  }
  if (next) {
    console.log('Next.js 0.7+ uploads available server maps with the SDK uploader. Maps can include original server source.');
    if (ask && options.sourcemaps === undefined) {
      options.sourcemaps = await askYes(ask)('Check and configure Next.js server map uploads?', true);
    }
    if (options.sourcemaps) planServerMaps(pkg, options.packageManager, snapshot, changes);
    else console.log('Build settings unchanged. Use upgrade --sourcemaps to check server map setup.');
  }
  const updated = editManifest(manifest, pkg);
  if (updated !== manifest) changes.set('package.json', updated);
  if (!changes.size && !options.install) return console.log('No changes needed.');
  if (options.install === undefined) options.install = ask ? await askYes(ask)('Install dependencies with ' + options.packageManager + '?', true) : true;
  if (ask && !await confirmPlan([...changes.keys()], options, ask)) return console.log('Cancelled. No files changed.');
  if (options.dryRun) {
    for (const path of changes.keys()) console.log('Would update %s', path);
    if (options.install) console.log('Would run %s install', options.packageManager);
    return;
  }
  apply(changes, originals, options.install && options.packageManager);
  const result = changes.size ? 'Updated ' + [...changes.keys()].join(', ') : 'Installed dependencies';
  console.log(pink('✓') + ' ' + result + '. Instrumentation and environment files preserved.');
  if (!options.install) console.log('Run %s install to update dependencies and the lockfile.', options.packageManager);
}
