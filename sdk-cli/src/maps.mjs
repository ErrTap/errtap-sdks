import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { connect } from './connection.mjs';
export { batches } from './link.mjs';
import { batches, footer, linkMaps, loadBatch, mapInfo, removeMaps, serverFile } from './link.mjs';
import { bar, bytes, dim, intro, item, outro, spin, step, table } from './terminal.mjs';

async function walk(dir) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && !['node_modules', '.git'].includes(entry.name)) found.push(...await walk(path));
    else if (entry.isFile() && /\.(?:[cm]?js|bundle|jsbundle)(?:\.map)?$/.test(entry.name)) found.push(path);
  }
  return found;
}

async function buildFiles(dir) {
  try {
    if (!(await lstat(dir)).isDirectory()) throw new Error('Expected a build directory at ' + dir);
    return await walk(dir);
  } catch (error) {
    if (error.code === 'ENOENT' && error.path === dir) return [];
    throw error;
  }
}

function validMap(map) {
  return map?.version === 3 && (Array.isArray(map.sections)
    ? map.sections.every(section => section?.offset && validMap(section.map))
    : Array.isArray(map.sources) && typeof map.mappings === 'string');
}

async function readMap(path, serverPath) {
  const text = await readFile(path, 'utf8');
  try {
    const parsed = JSON.parse(text);
    if (validMap(parsed)) {
      if (!serverPath) return mapInfo(path, text, parsed);
      const server = serverFile(serverPath, text, parsed);
      return server && { filename: server.filename, ...mapInfo(path, text, parsed) };
    }
  } catch { /* report the path without echoing source contents */ }
  throw new Error('Invalid v3 source map at ' + path);
}

async function collect(input, options) {
  const path = resolve(input);
  const stat = await lstat(path);
  if (stat.isFile() && path.endsWith('.map')) {
    const filename = options.bundle || basename(path).slice(0, -4);
    if (/[\\/]/.test(filename)) throw new Error('--bundle needs the runtime filename without a path.');
    return { files: [{ filename, ...await readMap(path) }], cleanup: [] };
  }
  if (!stat.isDirectory() || options.bundle) throw new Error('Use a build directory or a single .map file with --bundle.');
  const next = basename(path) === '.next';
  const paths = await buildFiles(next ? join(path, 'static') : path);
  const chunks = [], maps = [];
  for (const file of paths) {
    if (file.endsWith('.map')) maps.push(await readMap(file));
    else chunks.push({ path: file, text: await footer(file) });
  }
  if (next && !maps.length && options.delete) {
    throw new Error('No browser maps in .next/static. Enable productionBrowserSourceMaps before building.');
  }
  const files = linkMaps(chunks, maps, next ? path : undefined);
  if (next) {
    const serverPaths = (await buildFiles(join(path, 'server'))).filter(file => file.endsWith('.map'));
    for (const file of serverPaths) {
      const server = await readMap(file, relative(path, file));
      if (server) files.push(server);
    }
  }
  if (!files.length) throw new Error('No JavaScript source maps found. Enable source maps and build first.');
  return { files, cleanup: maps };
}

export async function uploadMaps(input, options, config) {
  const { release } = config;
  if (!release) throw new Error('Set ERRTAP_RELEASE to the release passed to SDK init().');
  intro('Source maps · ' + release);
  const { files, cleanup } = await spin('Reading ' + input, () => collect(input, options));
  if (options.delete && !cleanup.length) throw new Error('--delete only applies to build directories with public maps.');
  const plan = batches(files, release);
  const sized = files.map(f => [f.filename, f.bytes]).sort((a, b) => b[1] - a[1]);
  const total = bytes(sized.reduce((sum, [, size]) => sum + size, 0));
  const count = files.length + (files.length === 1 ? ' map' : ' maps');
  step(count + ' · ' + total);
  const shown = options.dryRun ? sized : sized.slice(0, 5);
  for (const row of table(shown.map(([name, size]) => [name, dim(bytes(size))]))) item('info', row);
  if (shown.length < sized.length) item('info', dim(sized.length - shown.length + ' more'));
  if (options.dryRun) {
    return outro('Dry run for ' + release + '. ' + count + ', ' + plan.length + (plan.length === 1 ? ' request, ' : ' requests, ') + (options.delete ? cleanup.length : 0) + ' to delete.');
  }
  const started = Date.now();
  const project = await spin('Uploading', async detail => {
    const { project, upload } = await connect(config, true);
    let done = 0;
    for (const batch of plan) {
      detail(bar(done, files.length));
      const result = await upload('sourcemaps', { release, files: await loadBatch(batch) });
      if (result?.uploaded !== batch.length) throw new Error('Incomplete upload receipt. Local maps retained.');
      done += batch.length;
    }
    return project;
  });
  step('Uploaded');
  item('ok', 'Uploaded ' + count + ' for ' + release + ' to project ' + project + dim('  ' + ((Date.now() - started) / 1000).toFixed(1) + 's'));
  if (options.delete) {
    await removeMaps(cleanup);
    item('ok', 'Removed ' + cleanup.length + ' public ' + (cleanup.length === 1 ? 'map' : 'maps') + ' from the build');
  }
  outro('Traces for ' + release + ' now resolve to your source.');
}
