// GENERATED from sdk-next/upload-sourcemaps.mjs by sdk/sync.mjs
import { basename, dirname, join, sep } from 'node:path';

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
