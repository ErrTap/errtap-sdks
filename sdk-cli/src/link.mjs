// GENERATED from sdk-next/upload-sourcemaps.mjs by sdk/sync.mjs
import { createHash } from 'node:crypto';
import { lstat, open, readFile, unlink } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';

/**
 * Pair every map with the chunk that uses it. Turbopack names a chunk and its map
 * differently ("08p_.js" → "3pba.js.map"), and other build plugins can remove the
 * sourceMappingURL, so fall back to the debug ID and then to a shared name.
 * Keep paths and sizes only until each batch is ready to send.
 */
export function linkMaps(chunks, maps, nextDir) {
  const byPath = new Map(maps.map((m) => [m.path, m]));
  // Identical chunks may carry the same debug ID across multiple routes.
  // A repeated ID alone is insufficient to identify a map.
  const byDebugId = new Map();
  const byDirectory = new Map();
  function indexUnique(index, key, map) {
    index.set(key, index.has(key) ? null : map);
  }
  for (const map of maps) if (map.debugId) {
    indexUnique(byDebugId, map.debugId, map);
    indexUnique(byDirectory, JSON.stringify([dirname(map.path), map.debugId]), map);
  }
  const used = new Set();
  const linked = [];
  // A sibling without a map must not fall back to another route's map.
  const paths = new Map();
  const chunkIds = new Map();
  const directoryIds = new Map();
  function add(chunk, info) {
    const filename = basename(chunk);
    if (paths.get(filename) !== chunk) indexUnique(paths, filename, chunk);
    linked.push({ filename, chunk, ...info });
  }
  const hints = chunks.map(({ path, text }) => {
    const tail = text.slice(-2000);
    const last = (key) => [...tail.matchAll(new RegExp(`^//[#@] ${key}=(\\S+)`, 'gm'))].pop()?.[1];
    const id = last('debugId');
    const localId = id && JSON.stringify([dirname(path), id]);
    indexUnique(paths, basename(path), path);
    if (id) {
      indexUnique(chunkIds, id, path);
      indexUnique(directoryIds, localId, path);
    }
    return { path, id, localId, url: last('sourceMappingURL') };
  });
  for (const { path, id, localId, url } of hints) {
    let map = url && byPath.get(join(dirname(path), decode(url.split(/[?#]/)[0])));
    if (!map && chunkIds.get(id) === path) map = byDebugId.get(id);
    map ||= byPath.get(`${path}.map`);
    if (!map && directoryIds.get(localId) === path) map = byDirectory.get(localId);
    if (!map) continue;
    used.add(map);
    add(path, map);
  }
  // A map no chunk claims keeps its own name, as before.
  for (const m of maps) if (!used.has(m)) add(m.path.replace(/\.map$/, ''), m);
  // Next can emit several page-<hash>.js chunks under different routes.
  // Keep the runtime chunk path for collisions, even for renamed Turbopack maps.
  if (nextDir) {
    for (const file of linked) {
      if (paths.get(file.filename) === null) file.filename = relative(nextDir, file.chunk).split(sep).join('/');
    }
  }
  return linked;
}

/**
 * Name a server map by its path in the build ("server/app/page.js"), because most server
 * files share a basename. Next names a server map after its file. Returns undefined for maps
 * with nothing to show: entry stubs, the bundler runtime and chunks holding only dependencies.
 */
export function serverFile(path, map, parsed) {
  let own;
  try {
    const { sources = [], sections = [] } = parsed ?? JSON.parse(map);
    own = [sources, ...sections.map((s) => s.map?.sources ?? [])]
      .flat()
      .some((s) => s && !/node_modules\/|\[turbopack\]/.test(s));
  } catch {
    return undefined;
  }
  return own ? { filename: path.split(sep).join('/').replace(/\.map$/, ''), map } : undefined;
}

function decode(url) {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

const digest = text => createHash('sha256').update(text).digest('hex');

export function mapInfo(path, text, parsed) {
  return { path, digest: digest(text), debugId: parsed.debugId || parsed.debug_id,
    bytes: Buffer.byteLength(text), escapedBytes: Buffer.byteLength(JSON.stringify(text)) };
}

async function verifiedMap(info) {
  if (!(await lstat(info.path)).isFile()) throw new Error('Expected a regular map file: ' + info.path);
  const text = await readFile(info.path, 'utf8');
  if (digest(text) !== info.digest) throw new Error('Source map changed during upload: ' + info.path);
  return text;
}

export async function removeMaps(maps) {
  for (const info of maps) {
    await verifiedMap(info);
    await unlink(info.path);
  }
}

export async function loadBatch(batch) {
  const files = [];
  for (const info of batch) files.push({ filename: info.filename, map: await verifiedMap(info) });
  return files;
}

// Only the footer can contain the chunk-to-map hints we inspect. Avoid
// decoding the full minified application and keep concurrent reads bounded.
export async function footer(path) {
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

// Count the full JSON envelope and escaped map data before any writes.
export function batches(files, release, limit = 10 * 1024 * 1024) {
  const result = [], names = new Set();
  const overhead = Buffer.byteLength(JSON.stringify({ release, files: [] }));
  let batch = [], bytes = overhead;
  for (const file of files) {
    if (!file.filename || file.filename.length > 300) throw new Error('Invalid map filename length.');
    if (names.has(file.filename)) throw new Error('Multiple maps target ' + file.filename + '. Give the chunks unique names.');
    names.add(file.filename);
    const size = file.escapedBytes == null ? Buffer.byteLength(JSON.stringify(file))
      : Buffer.byteLength(JSON.stringify({ filename: file.filename, map: '' })) - 2 + file.escapedBytes;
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
