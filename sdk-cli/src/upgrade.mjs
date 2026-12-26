import { lstatSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { parseExpression } from '@babel/parser';
import { diff, gt, lt, valid } from 'semver';
import { install, latest, lockfiles } from './manager.mjs';
import { dim, green, item, outro, spin, step, table, uninterrupted } from './terminal.mjs';
import { confirmPlan } from './wizard.mjs';
import { planServerMaps } from './next-upgrade.mjs';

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

async function apply(changes, originals, manager) {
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
      await install(manager);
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

export async function upgrade({ options, pkg, manifest, existing, ui }) {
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
  const versions = await spin('Checking npm for SDK releases', () => Promise.all(existing.map(latest)));
  step('SDK releases');
  const rows = packages.map(({ name, group, old, prefix, version }, index) => {
    const target = versions[index];
    if (gt(version, target)) throw new Error('Refusing to downgrade ' + name + '. No files changed.');
    if (name === '@errtap/next' && lt(target, '0.7.0')) throw new Error('Server maps require @errtap/next 0.7.0 or later.');
    group[name] = prefix + target;
    return old === group[name] ? [name, old, dim('current')] : [name, old + ' → ' + green(group[name]), dim(diff(version, target))];
  });
  table(rows).forEach((row, i) => item(packages[i].old === packages[i].group[packages[i].name] ? 'ok' : 'edit', row));

  if (next && options.sourcemaps !== false) await planMaps();
  async function planMaps() {
    if (!ui && !options.sourcemaps) return item('info', 'Build settings unchanged. Use upgrade --sourcemaps to check server map setup.');
    // Plan on copies first, so a question is only asked when there is something to decide.
    const draft = structuredClone(pkg), edits = new Map();
    let notes;
    try {
      notes = planServerMaps(draft, options.packageManager, snapshot, edits);
    } catch (error) {
      if (options.sourcemaps || !error.manual) throw error;
      step('Source maps');
      item('warn', error.manual + ' Leaving your build settings as they are.');
      return item('info', dim('Upload once after next build with errtap-upload-sourcemaps, unless CI already does.'));
    }
    step('Source maps');
    for (const [mark, text] of notes) item(mark, text);
    const edited = edits.size || JSON.stringify(draft.scripts) !== JSON.stringify(pkg.scripts);
    if (!edited) return;
    if (options.sourcemaps === undefined &&
        !await ui.confirm('Add server source map uploads?', true, 'Server traces then show your original code. Maps can include server source.')) return;
    if (draft.scripts) pkg.scripts = draft.scripts;
    for (const [path, text] of edits) changes.set(path, text);
  }

  const updated = editManifest(manifest, pkg);
  if (updated !== manifest) changes.set('package.json', updated);
  if (!changes.size && !options.install) return outro('No changes needed. Everything is up to date.');
  if (options.install === undefined) {
    options.install = ui ? await ui.confirm('Install dependencies with ' + options.packageManager + '?', true, 'Package lifecycle scripts stay disabled.') : true;
  }
  if (!await confirmPlan({ changes, originals }, options, ui)) return outro('Cancelled. No files changed.');
  if (options.dryRun) return outro('Dry run. No files changed.');
  step('Applying');
  await uninterrupted(() => apply(changes, originals, options.install && options.packageManager));
  item('ok', changes.size ? 'Updated ' + [...changes.keys()].join(', ') : 'Installed dependencies');
  item('ok', 'Instrumentation and environment files preserved');
  outro(options.install ? 'Upgrade complete. Rebuild and deploy to start using it.'
    : 'Run ' + options.packageManager + ' install to update dependencies and the lockfile.');
}
