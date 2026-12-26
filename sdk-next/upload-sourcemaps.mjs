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

import { readdir, readFile, unlink } from 'node:fs/promises';
import { join, basename, dirname, relative, sep } from 'node:path';
import { resolveDsn } from '@errtap/node';

const MAX_FILES = 50; // backend caps a batch at 50 files / 10MB body
const MAX_BYTES = 8 * 1024 * 1024; // headroom under the 10MB limit
const MAX_SERVER_BYTES = 9.5 * 1024 * 1024; // one server map: the backend rejects a 10MB body
const MAX_NAME = 300; // backend filename limit

// Size in the request body, where the map is a JSON string and every quote is escaped.
const bodySize = (map) => Buffer.byteLength(JSON.stringify(map));

// Split files into batches that fit the backend's 50-file / ~8MB limits.
// A single file larger than maxBytes still ships alone (the backend takes it up to 10MB).
export function planBatches(files, maxFiles = MAX_FILES, maxBytes = MAX_BYTES) {
  const batches = [];
  let cur = [];
  let bytes = 0;
  for (const f of files) {
    const size = bodySize(f.map);
    if (cur.length && (cur.length >= maxFiles || bytes + size > maxBytes)) {
      batches.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(f);
    bytes += size;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

/**
 * Pair every map with the chunk that uses it. Turbopack names a chunk and its map
 * differently ("08p_.js" → "3pba.js.map"), and other build plugins can remove the
 * sourceMappingURL, so fall back to the debug ID and then to a shared name.
 * Files are { path, text }; returns { filename, map } keyed by the chunk's basename.
 */
export function linkMaps(chunks, maps) {
  const byPath = new Map(maps.map((m) => [m.path, m]));
  let byDebugId;
  const used = new Set();
  const linked = [];
  for (const { path, text } of chunks) {
    const tail = text.slice(-2000);
    const last = (key) => [...tail.matchAll(new RegExp(`^//[#@] ${key}=(\\S+)`, 'gm'))].pop()?.[1];
    const url = last('sourceMappingURL');
    let map = url && byPath.get(join(dirname(path), decode(url.split(/[?#]/)[0])));
    if (!map && last('debugId')) {
      byDebugId ??= new Map(maps.map((m) => [debugIdOf(m.text), m]));
      map = byDebugId.get(last('debugId'));
    }
    map ||= byPath.get(`${path}.map`);
    if (!map) continue;
    used.add(map);
    linked.push({ filename: basename(path), map: map.text });
  }
  // A map no chunk claims keeps its own name, as before.
  for (const m of maps) if (!used.has(m)) linked.push({ filename: basename(m.path).replace(/\.map$/, ''), map: m.text });
  return linked;
}

/**
 * Name a server map by its path in the build ("server/app/page.js"), because most server
 * files share a basename. Next names a server map after its file. Returns undefined for maps
 * with nothing to show: entry stubs, the bundler runtime and chunks holding only dependencies.
 */
export function serverFile(path, map) {
  let own;
  try {
    const { sources = [], sections = [] } = JSON.parse(map);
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

function debugIdOf(text) {
  try {
    const map = JSON.parse(text);
    return map.debugId || map.debug_id;
  } catch {
    return undefined; // the server reports an invalid map
  }
}

async function walk(dir, ext) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await walk(p, ext)));
    else if (entry.name.endsWith(ext)) found.push(p);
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

  const staticDir = join(nextDir, 'static');
  const mapPaths = await walk(staticDir, '.js.map').catch(() => []);
  const serverPaths = await walk(join(nextDir, 'server'), '.js.map').catch(() => []);
  if (!mapPaths.length) {
    console.warn(`[errtap] no .js.map files under ${staticDir} — is productionBrowserSourceMaps enabled?`);
    if (!serverPaths.length) return;
  }

  const missing = [!token && 'ERRTAP_AUTH_TOKEN', !dsn && 'ERRTAP_DSN', !release && 'ERRTAP_RELEASE'].filter(Boolean);
  if (missing.length) {
    await Promise.all(mapPaths.map((p) => unlink(p).catch(() => {})));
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

  const read = (paths) => Promise.all(paths.map(async (path) => ({ path, text: await readFile(path, 'utf8') })));
  // Stored under the chunk's basename: that is the name a stack frame reports.
  const files = linkMaps(await read(await walk(staticDir, '.js')), await read(mapPaths));
  const browserCount = files.length;
  // One at a time: a large app has thousands of server maps, and most are skipped.
  for (const path of serverPaths) {
    const file = serverFile(relative(nextDir, path), await readFile(path, 'utf8'));
    if (!file) continue;
    if (file.filename.length > MAX_NAME || bodySize(file.map) > MAX_SERVER_BYTES) {
      console.warn(`[errtap] skipped ${file.filename}: its server sourcemap is over the upload limit.`);
      continue;
    }
    files.push(file);
  }

  let uploaded = 0;
  for (const batch of planBatches(files)) {
    const res = await fetch(uploadUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ release, files: batch.map(({ filename, map }) => ({ filename, map })) }),
    });
    if (!res.ok) throw new Error(`[errtap] upload failed ${res.status}: ${await res.text()}`);
    uploaded += batch.length;
  }

  // Remove the maps from the build output so source isn't publicly served.
  await Promise.all(mapPaths.map((p) => unlink(p).catch(() => {})));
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
  const byCount = planBatches(Array.from({ length: 120 }, (_, i) => mk(`${i}.js`, 1)), 50, MAX_BYTES);
  assert(byCount.length === 3 && byCount[0].length === 50 && byCount[2].length === 20, 'count batching');

  // byte cap: two ~4.9MB files can't share an 8MB batch
  const byBytes = planBatches([mk('a.js', 5000), mk('b.js', 5000), mk('c.js', 100)], 50, MAX_BYTES);
  assert(byBytes.length === 2 && byBytes[0].length === 1 && byBytes[1].length === 2, 'byte batching');

  // an oversize single file still ships in its own batch
  const solo = planBatches([mk('big.js', 9000)], 50, MAX_BYTES);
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
    ],
  ).map((f) => `${f.filename} ${f.map}`);
  assert(
    names.join('|') === 'url.js {"n":1}|debug.js {"debugId":"d-2"}|same.js {"n":3}|alone.js {"n":4}',
    `chunk to map links: ${names.join('|')}`,
  );

  // escaping counts towards the body: 5MB of quotes is 10MB on the wire
  assert(planBatches([{ map: '"'.repeat(5e6) }, mk('a.js', 1)]).length === 2, 'escaped size');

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
