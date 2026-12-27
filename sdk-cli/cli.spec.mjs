import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { batches } from "./src/maps.mjs";

const cli = fileURLToPath(new URL("./src/cli.mjs", import.meta.url));
const map = JSON.stringify({
  version: 3,
  sources: ["src/app.ts"],
  names: [],
  mappings: "AAAA",
  debug_id: "build-id",
});
const token = "etu_private";
const dsn = "https://et_client@api.errtap.com/42";

function project(t) {
  const cwd = mkdtempSync(join(tmpdir(), "errtap-cli-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (file, text) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  };
  const read = (file) => readFileSync(join(cwd, file), "utf8");
  const exists = (file) => existsSync(join(cwd, file));
  const run = async (args, env = {}, fails = false) => {
    const result = await promisify(execFile)(
      process.execPath,
      [cli, ...args.split(" ")],
      { cwd, env },
    ).catch((e) => e);
    assert.equal(
      result.code ?? 0,
      fails ? 1 : 0,
      result.stderr + result.stdout,
    );
    const output = result.stdout + result.stderr;
    assert.ok(
      !output.includes(token) && !output.includes("et_client"),
      "credentials leaked",
    );
    return output;
  };
  return { write, read, exists, run };
}

async function fixture(t) {
  const calls = [];
  const state = { project: 42, maps: 0 };
  const server = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    calls.push({ path: req.url, auth: req.headers.authorization, body });
    res.setHeader("content-type", "application/json");
    if (req.url === "/ingest/check") return res.end('{"project":42}');
    if (req.url === "/ingest/artifacts/check")
      return res.end(JSON.stringify(state));
    if (req.url === "/ingest/release") return res.end(data);
    if (req.url === "/ingest/sourcemaps") {
      if (state.fail && state.maps > 0) {
        res.writeHead(500);
        return res.end(token);
      }
      state.maps += body.files.length;
      return res.end(
        JSON.stringify({ uploaded: state.short ? 0 : body.files.length }),
      );
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const env = {
    ERRTAP_DSN: origin.replace("//", "//et_client@") + "/42",
    ERRTAP_AUTH_TOKEN: token,
    ERRTAP_ENDPOINT: origin,
    ERRTAP_RELEASE: "rev-7",
  };
  return { ...project(t), calls, state, env };
}

test("Next setup is repeatable, honors src and never writes a build secret", async (t) => {
  const { write, read, exists, run } = project(t);
  write(
    "package.json",
    '{"scripts":{"build":"next build"},"dependencies":{"next":"16"}}',
  );
  write("src/app/page.tsx", "export default function Page() {}");
  write(".env.local", "OTHER=keep");
  const env = { ERRTAP_DSN: dsn, ERRTAP_AUTH_TOKEN: token };
  await run("init --sourcemaps --dry-run", env);
  assert.equal(exists("src/instrumentation.js"), false);
  assert.equal(read(".env.local"), "OTHER=keep");
  await run("init --sourcemaps", env);
  await run("init --sourcemaps");
  assert.equal(
    read(".env.local"),
    "OTHER=keep\nNEXT_PUBLIC_ERRTAP_DSN=" + dsn + "\n",
  );
  assert.match(read("src/instrumentation.js"), /NEXT_RUNTIME !== 'nodejs'/);
  assert.match(
    read("src/instrumentation-client.js"),
    /NEXT_PUBLIC_ERRTAP_RELEASE/,
  );
  assert.match(read("next.config.mjs"), /productionBrowserSourceMaps: true/);
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.dependencies["@errtap/next"], "^0.7.0");
  assert.equal(
    pkg.scripts.postbuild,
    "errtap sourcemaps upload .next --delete --platform next",
  );
  for (const path of [
    "package.json",
    "src/instrumentation.js",
    "src/instrumentation-client.js",
    "next.config.mjs",
  ]) {
    assert.ok(!read(path).includes(token));
  }
});

test("init preserves existing hooks, config and scripts, even on partial conflicts", async (t) => {
  const { write, exists, read, run } = project(t);
  write("package.json", '{"dependencies":{"next":"16"}}');
  write("instrumentation-client.ts", "keep");
  await run("init --dsn " + dsn, {}, true);
  assert.equal(exists("instrumentation.js"), false);
  assert.equal(exists(".env.local"), false);
  assert.equal(read("instrumentation-client.ts"), "keep");
  write(
    "package.json",
    '{"scripts":{"build":"vite build","postbuild":"keep"},"devDependencies":{"vite":"7"}}',
  );
  await run("init --sourcemaps --dsn " + dsn, {}, true);
  assert.equal(exists("errtap.js"), false);
  assert.equal(JSON.parse(read("package.json")).scripts.postbuild, "keep");
});

test("Vite, Expo and Node initialize before the app entry, once", async (t) => {
  for (const [platform, sdk] of [
    ["vite", "browser"],
    ["expo", "react-native"],
    ["node", "node"],
  ]) {
    const { write, read, run } = project(t);
    write("package.json", '{"type":"module"}');
    write("src/start.js", "run();");
    const args = "init --platform " + platform + " --entry src/start.js";
    await run(args, { ERRTAP_DSN: dsn });
    await run(args);
    const file = platform === "node" ? "errtap.mjs" : "errtap.js";
    assert.equal(read("src/start.js"), "import '../" + file + "';\nrun();");
    assert.ok(read(file).includes("@errtap/" + sdk));
  }
});

test("doctor checks both credentials and counts without sending telemetry", async (t) => {
  const { run, env, calls } = await fixture(t);
  assert.match(
    await run("doctor", { ERRTAP_DSN: env.ERRTAP_DSN }),
    /Only the DSN/,
  );
  assert.match(await run("doctor --release rev-7", env, true), /No maps found/);
  assert.deepEqual(
    calls.map((c) => c.path),
    ["/ingest/check", "/ingest/check", "/ingest/artifacts/check"],
  );
  assert.equal(calls[0].auth, "DSN et_client");
  assert.equal(calls[2].auth, "Bearer " + token);
  assert.deepEqual(calls[2].body, { release: "rev-7" });
});

test("Next maps match Turbopack and server paths, deleting only browser maps after acknowledgment", async (t) => {
  const { env, calls, write, exists, run } = await fixture(t);
  write(".next/static/chunks/a.js", "code\n//# debugId=build-id");
  write(".next/static/chunks/x.js.map", map);
  write(".next/server/app/a/page.js.map", map);
  write(".next/server/app/b/page.js.map", map);
  write(
    ".next/server/vendor.js.map",
    map.replace("src/app", "node_modules/foo"),
  );
  const cmd = "sourcemaps upload .next --delete";
  await run(cmd + " --dry-run", { ERRTAP_RELEASE: "rev-7" });
  assert.equal(calls.length, 0);
  assert.ok(exists(".next/static/chunks/x.js.map"));
  await run(cmd, env);
  assert.equal(calls[2].auth, "Bearer " + token);
  assert.equal(calls[2].body.release, "rev-7");
  assert.deepEqual(calls[2].body.files.map((f) => f.filename).sort(), [
    "a.js",
    "server/app/a/page.js",
    "server/app/b/page.js",
  ]);
  assert.ok(
    !exists(".next/static/chunks/x.js.map") &&
      exists(".next/server/app/a/page.js.map"),
  );
  assert.match(await run("doctor --release rev-7", env), /3 maps stored/);
});

test("a missing token, untrusted host, wrong project or conflicting release blocks upload and deletion", async (t) => {
  const { env, calls, state, write, exists, run } = await fixture(t);
  write("dist/a.js.map", map);
  const cmd = "sourcemaps upload dist --delete";
  for (const change of [
    { ERRTAP_ENDPOINT: "" },
    { ERRTAP_AUTH_TOKEN: "" },
    { VITE_ERRTAP_RELEASE: "other" },
  ]) {
    await run(cmd, { ...env, ...change }, true);
  }
  assert.equal(calls.length, 0);
  state.project = 99;
  assert.match(await run(cmd, env, true), /different projects/);
  assert.equal(calls.length, 2);
  assert.ok(exists("dist/a.js.map"));
});

test("no partial cleanup when a later batch fails or a receipt is incomplete", async (t) => {
  const { env, state, write, exists, run } = await fixture(t);
  for (let i = 0; i < 51; i++) write("dist/" + i + ".js.map", map);
  state.fail = true;
  assert.match(
    await run("sourcemaps upload dist --delete", env, true),
    /HTTP 500/,
  );
  assert.equal(state.maps, 50);
  state.fail = false;
  state.short = true;
  assert.match(
    await run("sourcemaps upload dist --delete", env, true),
    /Incomplete/,
  );
  for (let i = 0; i < 51; i++) assert.ok(exists("dist/" + i + ".js.map"));
});

test("bad maps, collisions and missing output fail before any network call", async (t) => {
  const { env, calls, write, run } = await fixture(t);
  const cmd = "sourcemaps upload dist";
  await run(cmd, env, true);
  write("dist/a/index.js.map", map);
  write("dist/b/index.js.map", "{}");
  assert.match(await run(cmd, env, true), /Invalid v3/);
  write("dist/b/index.js.map", map);
  assert.match(await run(cmd, env, true), /Multiple maps/);
  assert.equal(calls.length, 0);
});

test("batch limits include escaped JSON, release, delimiters and UTF-8", () => {
  const files = ["α.js", "β.js"].map((filename) => ({ filename, map }));
  const size = Buffer.byteLength(JSON.stringify({ release: "é", files }));
  assert.equal(batches(files, "é", size).length, 1);
  assert.equal(batches(files, "é", size - 1).length, 2);
  assert.throws(() => batches(files, "é", 20), /size limit/);
});

test("mobile maps stay on disk and deployment markers are explicit", async (t) => {
  const { env, calls, write, exists, run } = await fixture(t);
  write("app.map", map);
  await run("sourcemaps upload app.map --bundle main.jsbundle", env);
  assert.equal(calls[2].body.files[0].filename, "main.jsbundle");
  assert.ok(exists("app.map"));
  await run("releases deploy", env, true);
  assert.equal(calls.length, 3);
  await run(
    "releases deploy --environment staging --deployment-id job-45",
    env,
  );
  assert.deepEqual(calls.at(-1).body, {
    version: "rev-7",
    environment: "staging",
    deploymentId: "job-45",
  });
});

test("generated hooks require public build settings and preserve Vite plugins", async (t) => {
  const { env, write, run, read, calls } = await fixture(t);
  write(
    "package.json",
    '{"scripts":{"build":"vite build"},"dependencies":{"vite":"7"}}',
  );
  write(
    "vite.config.ts",
    "export default defineConfig({\n  plugins: [react()],\n});",
  );
  write("src/main.tsx", "run();");
  await run("init --sourcemaps", env);
  assert.match(read("vite.config.ts"), /sourcemap: 'hidden'/);
  assert.match(read("vite.config.ts"), /plugins: \[react\(\)\]/);
  const cmd = JSON.parse(read("package.json")).scripts.postbuild.slice(
    "errtap ".length,
  );
  write("dist/app.js.map", map);
  assert.match(await run(cmd, env, true), /VITE_ERRTAP_RELEASE/);
  assert.equal(calls.length, 0);
  await run(cmd, { ...env, VITE_ERRTAP_RELEASE: env.ERRTAP_RELEASE });
  assert.equal(calls.at(-1).body.release, env.ERRTAP_RELEASE);
});

test("init rejects malformed or private keys before writing public settings", async (t) => {
  const { write, run, exists } = project(t);
  write("package.json", "{}");
  for (const value of [
    token,
    dsn + "\nSECRET=bad",
    "https://etu_private@api.errtap.com/42",
  ]) {
    await run("init", { ERRTAP_DSN: value }, true);
  }
  assert.ok(!exists(".env.local"));
});

test('Commander supports explicit non-interactive setup and safe env replacement', async t => {
  const { write, read, run, exists } = project(t);
  write('package.json', '{"dependencies":{"next":"16"}}');
  write('.env.local', 'OTHER=keep\r\nNEXT_PUBLIC_ERRTAP_DSN=https://et_old@api.errtap.com/11\r\n');
  const args = 'init --no-wizard --no-install --no-sourcemaps --dsn ' + dsn;
  assert.match(await run(args, {}, true), /--replace/);
  await run(args + ' --replace');
  assert.equal(read('.env.local'), 'OTHER=keep\r\nNEXT_PUBLIC_ERRTAP_DSN=' + dsn + '\r\n');
  assert.ok(!exists('next.config.mjs'));
  assert.match(await run('init --help'), /--no-wizard/);
  assert.match(await run('sourcemaps upload --help'), /--bundle/);
  assert.match(await run('login --no-wizard --no-open --replace --dry-run'), /Would update .env.local/);
});

test('wizard accepts the detected framework, allows an override and honors cancellation', async () => {
  const { wizard, confirmPlan } = await import('./src/wizard.mjs');
  let answers = ['vite', false, 'browser', false];
  const next = async () => answers.shift();
  const ui = { select: next, confirm: next, text: next };
  const opts = {};
  await wizard(opts, 'vite', { scripts: { build: 'vite build' } }, {}, ui);
  assert.deepEqual(opts, { platform: 'vite', sourcemaps: false, install: false, browser: true });
  const plan = { changes: new Map([['a.js', 'new\n']]), originals: new Map([['a.js', 'old\n']]) };
  answers = ['diff', 'cancel'];
  assert.equal(await confirmPlan(plan, opts, ui), false);
  answers = ['apply'];
  assert.equal(await confirmPlan(plan, opts, ui), true);
  answers = ['vite'];
  const override = { dsn, install: false };
  await wizard(override, 'next', {}, {}, ui);
  assert.equal(override.platform, 'vite');
});

test('browser pairing updates only the local DSN and keeps the map token outside the application', async t => {
  const { run, write, read, exists } = project(t);
  const home = mkdtempSync(join(tmpdir(), 'errtap-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const privateToken = 'etm_' + 'a'.repeat(48);
  const device = 'b'.repeat(64);
  const calls = [];
  let publicDsn;
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    calls.push({ path: req.url, auth: req.headers.authorization, data: JSON.parse(data) });
    res.setHeader('content-type', 'application/json');
    if (req.url.endsWith('/start')) return res.end(JSON.stringify({ code: 'ABCD2345', device }));
    if (req.url.endsWith('/poll')) return res.end(JSON.stringify({ state: 'approved', dsn: publicDsn, token: privateToken }));
    res.end('{"project":42}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const api = 'http://127.0.0.1:' + server.address().port;
  publicDsn = api.replace('//', '//et_client@') + '/42';
  const env = { HOME: home, ERRTAP_ENDPOINT: api, ERRTAP_APP_URL: api };
  write('package.json', '{"dependencies":{"next":"16"}}');
  const output = await run('login --no-open --no-wizard --sourcemaps', env);
  assert.ok(!output.includes(privateToken) && !output.includes(device));
  assert.deepEqual(calls[0].data, { platform: 'next', maps: true });
  assert.deepEqual(calls[1].data, { code: 'ABCD2345', device });
  assert.equal(read('.env.local'), 'NEXT_PUBLIC_ERRTAP_DSN=' + publicDsn + '\n');
  assert.equal(read('package.json'), '{"dependencies":{"next":"16"}}');
  assert.ok(!exists('instrumentation.js'));
  await run('doctor', env);
  assert.equal(calls.at(-1).auth, 'Bearer ' + privateToken);
  await run('releases deploy --release v1 --environment staging', env, true);
  assert.equal(calls.length, 4);
  write('.env.local', 'NEXT_PUBLIC_ERRTAP_DSN=' + publicDsn.replace('et_client', 'et_other') + '\n');
  await run('doctor', env);
  assert.equal(calls.at(-1).auth, 'DSN et_other');
  assert.equal(calls.length, 5);
});

test('init respects the package manager, lockfile and explicit override', async t => {
  for (const [lock, manager] of [['bun.lockb','bun'], ['bun.lock','bun'], ['yarn.lock','yarn'], ['pnpm-lock.yaml','pnpm'], ['package-lock.json','npm']]) {
    const { write, run, read } = project(t);
    write('package.json', JSON.stringify({ scripts: { build: 'vite build' }, devDependencies: { vite: '7' } }));
    write(lock, '');
    const args = 'init --no-wizard --sourcemaps --install --dry-run';
    assert.match(await run(args), new RegExp('Package manager: ' + manager + ' '));
    assert.match(await run(args + ' --package-manager yarn'), /Package manager: yarn /);
    for (let i = 0; i < 2; i++) await run('init --no-wizard --sourcemaps --no-install --dsn ' + dsn);
    const {scripts} = JSON.parse(read('package.json'));
    assert.equal((JSON.stringify(scripts).match(/errtap sourcemaps/g) || []).length, 1);
    if (manager !== 'npm') assert.match(scripts.build, /^vite build && errtap sourcemaps upload dist --delete --platform vite$/);
  }
});

test('workspace roots are detected, conflicting lockfiles require a choice and unknown managers cannot execute', async t => {
  const {detectManager} = await import('./src/manager.mjs');
  const root = mkdtempSync(join(tmpdir(), 'errtap-workspace-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root,'pnpm-workspace.yaml'),'');
  assert.equal(detectManager({}, join(root,'apps','web')), 'pnpm');
  const {write, run, exists} = project(t);
  write('package.json','{}');
  write('yarn.lock','');
  write('bun.lock','');
  assert.match(await run('init --dry-run', {}, true), /--package-manager/);
  assert.match(await run('init --dry-run --package-manager echo', {}, true), /invalid/);
  write('package.json','{"packageManager":"yarn@4.19.0"}');
  assert.match(await run('init --dry-run'), /Package manager: yarn/);
  assert.equal(exists('errtap.mjs'),false);
});

for (const [next, flags, webpack] of [
  ["^15.5.0", "", true], ["15.5.1", " --turbo", false],
  ["16", "", false], ["16", " --webpack", true],
]) {
  test("init chooses server map settings for Next " + next + flags, async t => {
    const { write, run, read } = project(t);
    write("package.json", JSON.stringify({ scripts: { build: "next build" + flags }, dependencies: { next } }));
    await run("init --sourcemaps", { ERRTAP_DSN: dsn });
    assert.equal(read("next.config.mjs").includes("serverSourceMaps: true"), webpack);
  });
}

test("Next browser collisions use the chunk path including renamed Turbopack maps", async t => {
  const { env, calls, write, run } = await fixture(t);
  write(".next/static/app/a/page.js", "//# sourceMappingURL=other.js.map");
  write(".next/static/app/a/other.js.map", map);
  write(".next/static/app/b/page.js.map", map.replace("app.ts", "other.ts"));
  await run("sourcemaps upload .next", env);
  assert.deepEqual(calls[2].body.files.map(f => f.filename).sort(), ["static/app/a/page.js", "static/app/b/page.js"]);
});

test("repeated Next debug IDs stay on their own route and unmapped siblings get no fallback", async t => {
  const { env, calls, write, run } = await fixture(t);
  for (const route of ["a", "b"]) {
    write(".next/static/" + route + "/page.js", "//# debugId=build-id");
    write(".next/static/" + route + (route === "a" ? "/page.js.map" : "/other.js.map"), map.replace("app.ts", route + ".ts"));
  }
  write(".next/static/a/only.js", "//# debugId=one");
  write(".next/static/a/only.js.map", map.replace("build-id", "one"));
  write(".next/static/b/only.js", "//# debugId=one");
  await run("sourcemaps upload .next", env);
  const files = calls[2].body.files;
  assert.equal(files.length, 3);
  for (const route of ["a", "b"]) {
    const file = files.find(f => f.filename === "static/" + route + "/page.js");
    assert.equal(JSON.parse(file.map).sources[0], "src/" + route + ".ts");
  }
  assert.ok(files.some(f => f.filename === "static/a/only.js"));
});
