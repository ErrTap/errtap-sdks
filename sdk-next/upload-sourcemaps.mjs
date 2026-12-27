#!/usr/bin/env node
// Upload a Next.js build's sourcemaps to ErrTap, then delete the browser ones so the
// source isn't served publicly (the maps live on ErrTap for symbolication). Server maps
// are never served, so they stay in the build.
//
// Usage (as a postbuild step):  errtap-upload-sourcemaps [.next dir]
// Env:
//   ERRTAP_AUTH_TOKEN   upload token (Project settings → Upload tokens). A secret:
//                       set it in CI only, never as a NEXT_PUBLIC_ variable.
//   ERRTAP_DSN | NEXT_PUBLIC_ERRTAP_DSN   the project DSN — only used to find the host
//   ERRTAP_RELEASE | NEXT_PUBLIC_ERRTAP_RELEASE | VERCEL_GIT_COMMIT_SHA   release tag
//   ERRTAP_ENDPOINT   ingest origin, required only for bare-key DSNs
//
// The release MUST match what the client and server SDKs send, or
// events tagged with a different release won't find these maps and stay minified.

import { createHash } from 'node:crypto';
import { lstat, open, readdir, readFile, unlink } from 'node:fs/promises';
import { join, basename, dirname, relative, sep } from 'node:path';
import { resolveDsn } from '@errtap/node';

const MAX_SERVER_BYTES = 9.5 * 1024 * 1024;
const MAX_NAME = 300;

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

async function walk(dir, optional = true) {
  const found = [];
  let entries;
  try {
    if ((await lstat(dir)).isSymbolicLink()) throw new Error('Unexpected symlink in build: ' + dir);
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (optional && error.code === 'ENOENT') return [];
    throw error;
  }
  for (const entry of entries) {
    const p = join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error('Unexpected symlink in build: ' + p);
    if (entry.isDirectory()) found.push(...(await walk(p, false)));
    else if (/\.js(?:\.map)?$/.test(entry.name)) found.push(p);
  }
  return found;
}

async function main() {
  if (process.argv.includes('--selftest')) return selftest();

  const dsn = process.env.ERRTAP_DSN || process.env.NEXT_PUBLIC_ERRTAP_DSN;
  const token = process.env.ERRTAP_AUTH_TOKEN;
  const release =
    process.env.ERRTAP_RELEASE ||
    process.env.NEXT_PUBLIC_ERRTAP_RELEASE ||
    process.env.VERCEL_GIT_COMMIT_SHA;
  const arg = process.argv[2];
  const nextDir = arg && !arg.startsWith('-') ? arg : '.next';

  if (!(await lstat(nextDir)).isDirectory()) throw new Error('Expected a build directory: ' + nextDir);
  const staticDir = join(nextDir, 'static');
  const paths = await walk(staticDir);
  const mapPaths = paths.filter(p => p.endsWith('.map'));
  const serverPaths = (await walk(join(nextDir, 'server'))).filter(p => p.endsWith('.map'));
  if (!mapPaths.length) {
    console.warn(`[errtap] no .js.map files under ${staticDir} — is productionBrowserSourceMaps enabled?`);
    if (!serverPaths.length) return;
  }

  const missing = [!token && 'ERRTAP_AUTH_TOKEN', !dsn && 'ERRTAP_DSN', !release && 'ERRTAP_RELEASE'].filter(Boolean);
  if (missing.length) {
    for (const path of mapPaths) await unlink(path);
    const message = `[errtap] ${missing.join(', ')} not set — removed ${mapPaths.length} sourcemaps without uploading so source is not published.`;
    if (dsn && release && !token) {
      // Upload was configured, so this is an upgrade from DSN-authenticated uploads:
      // say so loudly instead of silently losing symbolication.
      console.error(
        `${message}\n[errtap] Sourcemap uploads now need an upload token: create one in Project settings → Upload tokens and set ERRTAP_AUTH_TOKEN in your build environment.`,
      );
    } else {
      console.warn(message);
    }
    return;
  }

  const resolved = resolveDsn(dsn, process.env.ERRTAP_ENDPOINT);
  if (!resolved) {
    throw new Error('[errtap] could not resolve DSN — use a URL DSN or set ERRTAP_ENDPOINT for a bare key');
  }
  const uploadUrl = new URL('/ingest/sourcemaps', resolved.endpoint).toString();

  const chunks = [], maps = [];
  for (const path of paths) {
    if (path.endsWith('.js')) chunks.push({ path, text: await footer(path) });
    else {
      const text = await readFile(path, 'utf8');
      let parsed;
      try { parsed = JSON.parse(text); } catch { /* report only the path */ }
      if (!parsed) throw new Error('Invalid browser source map: ' + path);
      maps.push(mapInfo(path, text, parsed));
    }
  }
  const files = linkMaps(chunks, maps, nextDir);
  const browserCount = files.length;
  // One at a time: a large app has thousands of server maps, and most are skipped.
  for (const path of serverPaths) {
    const file = serverFile(relative(nextDir, path), await readFile(path, 'utf8'));
    if (!file) continue;
    const info = mapInfo(path, file.map, {});
    if (file.filename.length > MAX_NAME || info.escapedBytes > MAX_SERVER_BYTES) {
      console.warn(`[errtap] skipped ${file.filename}: its server sourcemap is over the upload limit.`);
      continue;
    }
    files.push({ filename: file.filename, ...info });
  }

  let uploaded = 0;
  for (const batch of batches(files, release)) {
    const res = await fetch(uploadUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ release, files: await loadBatch(batch) }),
    });
    if (!res.ok) throw new Error(`[errtap] upload failed ${res.status}: ${await res.text()}`);
    if ((await res.json())?.uploaded !== batch.length) throw new Error('Incomplete upload receipt. Local maps retained.');
    uploaded += batch.length;
  }

  // Remove the maps from the build output so source isn't publicly served.
  await removeMaps(maps);
  console.log(
    `[errtap] uploaded ${uploaded} sourcemaps for release "${release}" (${browserCount} browser, ${files.length - browserCount} server) and removed the browser maps from the build.`,
  );
}

function selftest() {
  const assert = (cond, msg) => {
    if (!cond) throw new Error(`selftest failed: ${msg}`);
  };
  const mk = (name, kb) => ({ filename: name, map: 'x'.repeat(kb * 1024) });

  // count cap: 120 tiny files -> 50 + 50 + 20
  const byCount = batches(Array.from({ length: 120 }, (_, i) => mk(`${i}.js`, 1)), 'test');
  assert(byCount.length === 3 && byCount[0].length === 50 && byCount[2].length === 20, 'count batching');

  // byte cap: two ~5.2MB files cannot share a 10MB batch
  const byBytes = batches([mk('a.js', 5300), mk('b.js', 5300), mk('c.js', 100)], 'test');
  assert(byBytes.length === 2 && byBytes[0].length === 1 && byBytes[1].length === 2, 'byte batching');

  // an oversize single file still ships in its own batch
  const solo = batches([mk('big.js', 9000)], 'test');
  assert(solo.length === 1 && solo[0].length === 1, 'oversize solo');

  // the stored name is the chunk's, however the build links it to its map
  const names = linkMaps(
    [
      { path: 's/url.js', text: 'x\n//# debugId=other\n//# sourceMappingURL=%5Bm%5D1.js.map' },
      { path: 's/debug.js', text: 'x\n\n//# debugId=d-2\n' },
      { path: 's/same.js', text: 'x' },
      { path: 's/none.js', text: 'x' },
    ],
    [
      { path: 's/[m]1.js.map', text: '{"n":1}' },
      { path: 's/m2.js.map', text: '{"debugId":"d-2"}' },
      { path: 's/same.js.map', text: '{"n":3}' },
      { path: 's/alone.js.map', text: '{"n":4}' },
    ].map(m => ({ ...m, ...mapInfo(m.path, m.text, JSON.parse(m.text)) })),
  ).map((f) => `${f.filename} ${f.text}`);
  assert(
    names.join('|') === 'url.js {"n":1}|debug.js {"debugId":"d-2"}|same.js {"n":3}|alone.js {"n":4}',
    `chunk to map links: ${names.join('|')}`,
  );

  // escaping counts towards the body: 5MB of quotes is 10MB on the wire
  assert(batches([{ filename: 'quotes.js', map: '"'.repeat(5e6) }, mk('a.js', 600)]).length === 2, 'escaped size');

  // server maps keep their path; ones without application code are skipped
  const server = (sources, extra) => serverFile(join('server', 'app', 'page.js.map'), JSON.stringify({ sources, ...extra }));
  assert(server(['../../lib/a.js', 'node_modules/x/i.js'])?.filename === 'server/app/page.js', 'server path');
  assert(server([], { sections: [{ map: { sources: ['a.js'] } }] }), 'sectioned server map');
  assert(!server([]) && !server(['../node_modules/x/i.js', 'turbopack:///[turbopack]/r.ts']), 'server maps to skip');
  assert(!serverFile('server/a.js.map', 'not json'), 'corrupt server map');

  console.log('selftest ok');
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
