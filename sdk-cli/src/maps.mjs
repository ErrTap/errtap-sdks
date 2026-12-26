import { lstat, open, readdir, readFile, unlink } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { connect } from './connection.mjs';
import { linkMaps, serverFile } from './link.mjs';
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

async function readMap(path) {
  const text = await readFile(path, 'utf8');
  try {
    if (validMap(JSON.parse(text))) return text;
  } catch { /* report the path without echoing source contents */ }
  throw new Error('Invalid v3 source map at ' + path);
}

// Only the footer can contain the chunk-to-map hints we inspect. Avoid
// decoding the full minified application and keep concurrent reads bounded.
async function footer(path) {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, 8000);
    const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(length), 0, length, size - length);
    return buffer.toString('utf8', 0, bytesRead).slice(-2000);
  } finally {
    await handle.close();
  }
}

async function* readFiles(paths) {
  for (let i = 0; i < paths.length; i += 8) {
    yield* await Promise.all(paths.slice(i, i + 8).map(async path => ({
      path, text: await (path.endsWith('.map') ? readMap(path) : footer(path)),
    })));
  }
}

async function collect(input, options) {
  const path = resolve(input);
  const stat = await lstat(path);
  if (stat.isFile() && path.endsWith('.map')) {
    const filename = options.bundle || basename(path).slice(0, -4);
    if (/[\\/]/.test(filename)) throw new Error('--bundle needs the runtime filename without a path.');
    return { files: [{ filename, map: await readMap(path) }], cleanup: [] };
  }
  if (!stat.isDirectory() || options.bundle) throw new Error('Use a build directory or a single .map file with --bundle.');
  const next = basename(path) === '.next';
  const paths = await buildFiles(next ? join(path, 'static') : path);
  const chunks = [], maps = [];
  for await (const file of readFiles(paths)) {
    (file.path.endsWith('.map') ? maps : chunks).push(file);
  }
  if (next && !maps.length && options.delete) {
    throw new Error('No browser maps in .next/static. Enable productionBrowserSourceMaps before building.');
  }
  const files = linkMaps(chunks, maps);
  if (next) {
    const serverPaths = (await buildFiles(join(path, 'server'))).filter(file => file.endsWith('.map'));
    for await (const file of readFiles(serverPaths)) {
      const server = serverFile(relative(path, file.path), file.text);
      if (server) files.push(server);
    }
  }
  if (!files.length) throw new Error('No JavaScript source maps found. Enable source maps and build first.');
  return { files, cleanup: maps.map(m => m.path) };
}

// Count the full JSON envelope and escaped map data before any writes.
export function batches(files, release, limit = 10 * 1024 * 1024) {
  const result = [], names = new Set();
  const overhead = Buffer.byteLength(JSON.stringify({ release, files: [] }));
  let batch = [], bytes = overhead;
  for (const file of files) {
    if (!file.filename || file.filename.length > 300) throw new Error('Invalid map filename length.');
    if (names.has(file.filename)) throw new Error('Multiple maps target ' + file.filename + '. Give the chunks unique names.');
    names.add(file.filename);
    const size = Buffer.byteLength(JSON.stringify(file));
    if (size + overhead > limit) throw new Error(file.filename + ' exceeds the request size limit. Split the bundle.');
    if (batch.length === 50 || bytes + size + 1 > limit) {
      if (batch.length) result.push(batch);
      batch = [];
      bytes = overhead;
    }
    bytes += size + (batch.length ? 1 : 0);
    batch.push(file);
  }
  if (batch.length) result.push(batch);
  return result;
}

export async function uploadMaps(input, options, config) {
  const { release } = config;
  if (!release) throw new Error('Set ERRTAP_RELEASE to the release passed to SDK init().');
  intro('Source maps · ' + release);
  const { files, cleanup } = await spin('Reading ' + input, () => collect(input, options));
  if (options.delete && !cleanup.length) throw new Error('--delete only applies to build directories with public maps.');
  const plan = batches(files, release);
  const sized = files.map(f => [f.filename, Buffer.byteLength(f.map)]).sort((a, b) => b[1] - a[1]);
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
      const result = await upload('sourcemaps', { release, files: batch });
      if (result?.uploaded !== batch.length) throw new Error('Incomplete upload receipt. Local maps retained.');
      done += batch.length;
    }
    return project;
  });
  step('Uploaded');
  item('ok', 'Uploaded ' + count + ' for ' + release + ' to project ' + project + dim('  ' + ((Date.now() - started) / 1000).toFixed(1) + 's'));
  if (options.delete) {
    for (const path of cleanup) await unlink(path);
    item('ok', 'Removed ' + cleanup.length + ' public ' + (cleanup.length === 1 ? 'map' : 'maps') + ' from the build');
  }
  outro('Traces for ' + release + ' now resolve to your source.');
}
