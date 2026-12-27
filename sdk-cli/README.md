# ErrTap CLI

Connect an existing ErrTap project to an app, check its credentials, upload JavaScript source maps and record deployments. The CLI runs on Node.js 22.12+ and uses Commander.js for commands and help. Apps still use their normal runtime SDK.

- Package: [`@errtap/cli` v0.3.1](https://www.npmjs.com/package/@errtap/cli/v/0.3.1)
- Docs: [docs.errtap.com/cli](https://docs.errtap.com/cli)

## Run from the app directory

Choose the command for your package manager. Each example pins the CLI version so you can repeat the setup. Use `@latest` in place of the version to follow new releases.

| Package manager | Start setup |
| --- | --- |
| npm | `npx @errtap/cli@0.3.1 init` |
| pnpm | `pnpm --package=@errtap/cli@0.3.1 dlx errtap init` |
| Yarn 2+ | `yarn dlx -p @errtap/cli@0.3.1 errtap init` |
| Yarn Classic | `npx @errtap/cli@0.3.1 init --package-manager yarn` |
| Bun | `bunx --package @errtap/cli@0.3.1 errtap init` |

Setup checks the nearest `packageManager` field or lockfile, including workspace roots. Use `--package-manager npm|pnpm|yarn|bun` to override detection. If your registry enforces a minimum release age, wait for new packages to become available. After installing the CLI as a development dependency, run `npm exec -- errtap`, `pnpm exec errtap`, `yarn errtap` or `bun run errtap` with the same arguments.

## Commands

Run `errtap` on its own in a terminal for a menu that shows how the app is set up and what you can do next.

| Command | What it does |
| --- | --- |
| `init` | Set up an app, or upgrade the ErrTap SDKs it already has |
| `upgrade` | Upgrade SDKs and preserve application code |
| `login` / `logout` | Connect a project in the browser, or forget the upload credential saved for this app |
| `status` | Show the framework, SDKs, project and uploader without network requests |
| `doctor` | Check SDK versions, credentials and source maps, with a fix for each problem |
| `test` | Send one labelled test error to confirm events arrive |
| `open [dashboard\|docs]` | Open ErrTap in your browser |
| `sourcemaps upload` | Upload source maps with progress and sizes |
| `releases deploy` | Mark a deployment |

`status` and `doctor` accept `--json` for scripts. `doctor` exits with code 1 when a check fails, including a private upload token stored in a public build variable. `test` counts towards usage and can trigger alert rules. It asks first in a terminal, and `--yes` skips the question.

## Guided setup

1. Use the arrow keys or a number to choose a framework, then press Enter. The detected one is selected. Press Esc to cancel at any question.
2. Next.js and Vite apps with a build script can turn on automatic source map uploads. Choose whether to install dependencies with your detected manager.
3. Use your existing DSN, paste one from **Project settings → Client keys**, or sign in through the browser. Review the file list, choose **View diff** to see every edited line, then apply or cancel.
4. For browser sign-in, enter the eight-character code from your own terminal, select a project and approve the connection. The CLI writes the public DSN to the framework variable in `.env.local`. Set that variable on the deployment host separately.

To pair an already instrumented app, run `npx @errtap/cli@0.3.1 login`. Add `--sourcemaps` for local map access. The browser uses your normal dashboard session. It requires owner, admin or developer access and an active client key. The terminal receives no dashboard cookie or account token. Codes expire after ten minutes and can be redeemed once. Declining the request leaves the app unchanged.

When you approve source maps, the CLI saves a map-only credential under `~/.errtap` with mode `0600`, keyed by app directory and DSN. It can upload and count maps for this project. Revoke it in **Project settings → Upload tokens** when you no longer need it. Each new approval with map access creates a separate token. Moving the app or changing its DSN requires a new pairing. Keep `.env.local` out of Git.

For self-hosted pairing, export `ERRTAP_APP_URL` for the dashboard and `ERRTAP_ENDPOINT` for the API. Use `--no-open` to open the displayed address yourself. The CLI polls the API, so pairing also works in a remote terminal.

## Upgrade an existing installation

Run `init` in an existing app and the wizard offers to upgrade the SDKs it finds. To review an upgrade directly, run the first command below. Remove `--dry-run` to apply the changes.

```bash
npx @errtap/cli@0.3.1 upgrade --sourcemaps --dry-run
npx @errtap/cli@0.3.1 upgrade --sourcemaps
```

Use `--sourcemaps` for Next.js. For other SDKs, run `npx @errtap/cli@0.3.1 upgrade`. The CLI checks npm’s latest stable releases for direct ErrTap dependencies in the current app. It preserves exact pins, caret or tilde prefixes and dependency sections. It leaves your instrumentation, entry points, DSN and environment files alone. No sign-in is required.

An app on `@errtap/next@^0.7.0` can move to `^0.7.1` while keeping its existing uploader. Check your build script to see which package handles uploads.

| Build command | Version to use |
| --- | --- |
| `errtap-upload-sourcemaps` | `@errtap/next@0.7.1` |
| `errtap sourcemaps upload .next` | `@errtap/cli@0.3.1` |

If your build uses a local CLI, update the development dependency and commit the lockfile. Running a newer CLI with `npx` for a preview leaves the installed version unchanged.

Next.js 15 uses Webpack by default. Next.js 16 defaults to Turbopack, which generates server maps automatically. The CLI respects explicit `--webpack`, `--turbo` and `--turbopack` flags. For Webpack, the CLI adds `experimental.serverSourceMaps: true` to a static Next.js config without replacing other settings.

If there is no upload hook, the CLI can add the SDK uploader to a standard Next.js build. The CLI also recognizes a build script that runs your own uploader file, such as `node scripts/upload-maps.mjs`, and keeps it. If the wizard cannot update your build settings safely, it explains why and continues with the SDK upgrade. Check for separate CI upload steps before accepting a new hook.

Server maps can include original server code. Keep secrets in environment variables. Set the project DSN and `ERRTAP_AUTH_TOKEN` in CI, and use the same release for the SDK and upload. Rebuild and check the server map count in the build output.

- `--no-sourcemaps` leaves build scripts and map settings unchanged. Existing uploaders still run and the upgraded SDK can include server maps.
- `--no-wizard` skips questions. By default the CLI runs the detected package manager when changes are needed. Add `--no-install` to update the files yourself before installing.
- Custom dependency sources, ambiguous config, explicit opt-outs and conflicting scripts require manual review. With an explicit `--sourcemaps`, the CLI stops before writing and explains what to check. Use `upgrade --no-sourcemaps` to update supported dependencies separately.
- If installation fails or you press Ctrl+C, the CLI restores its edits and the package manager lockfile. Rerun your installer if it partially updated installed packages.

## Skip the wizard

```sh
# Preview with no browser, network requests or file changes
npx @errtap/cli@0.3.1 init --no-wizard --platform vite --sourcemaps --dry-run

# Unattended setup using an existing public DSN
npx @errtap/cli@0.3.1 init --no-wizard --dsn "$ERRTAP_DSN" --no-sourcemaps --install

# Skip the terminal questions while keeping browser approval
npx @errtap/cli@0.3.1 init --no-wizard --browser --platform next --sourcemaps --install

# Update credentials without editing application code
npx @errtap/cli@0.3.1 login --no-wizard --replace --sourcemaps
npx @errtap/cli@0.3.1 doctor
```

Non-interactive shells and CI skip the wizard automatically. Replacing an existing DSN requires confirmation or `--replace`. Use `--no-install` to manage dependencies yourself. Set `NO_COLOR=1` for plain output. Run `errtap init --help` for all setup options.

## What setup changes

Run in the directory containing your application's `package.json`. The CLI detects Next.js, Expo and Vite from dependencies. Specify `--platform` when multiple frameworks are present. Use `--install` to run the selected installer with lifecycle scripts disabled, or use `--no-install` and install with your usual package manager.

| Command | Files and runtime |
| --- | --- |
| `errtap init --platform next --sourcemaps` | Next.js 15.3+ server and browser instrumentation at the root or under `src/`. Server initialization skips Edge. Set `NEXT_PUBLIC_ERRTAP_DSN` and `NEXT_PUBLIC_ERRTAP_RELEASE`. |
| `errtap init --platform vite --sourcemaps` | Creates `errtap.js` and imports it from a standard `src/main.*` entry. Set `VITE_ERRTAP_DSN` and `VITE_ERRTAP_RELEASE`. |
| `errtap init --platform node` | Creates `errtap.mjs`. Start with `node --env-file=.env.local --import ./errtap.mjs server.js` or use `--entry server.mjs` to add the import. Set `ERRTAP_DSN` and `ERRTAP_RELEASE`. |
| `errtap init --platform expo` | Imports `errtap.js` in the detected entry. Set `EXPO_PUBLIC_ERRTAP_DSN` and `EXPO_PUBLIC_ERRTAP_RELEASE`. |

Use `--entry path` for a custom JS or TS entry outside Next.js. Review the changes before committing. If an existing instrumentation file or postbuild script conflicts, setup stops before writing. Merge the suggested code into the existing hook. Keep only one uploader. For other frameworks, keep your SDK setup and use the commands below independently.

## Build and upload

Setup enables server maps for Next.js 15 builds using the default Webpack compiler. Explicit `--webpack`, `--turbo` and `--turbopack` flags take precedence. Use a new release when a rebuild changes a map. An identical upload can be retried safely. Next.js browser chunks that share a name keep their paths under `static/`.

For Next.js and Vite, `--sourcemaps` enables map output in a new or simple config and adds an npm postbuild command or chains the uploader to the build script for pnpm, Yarn and Bun. Check existing configs when prompted. Next.js needs `productionBrowserSourceMaps: true` and Webpack needs `experimental.serverSourceMaps: true` for server maps. Vite needs `build.sourcemap: 'hidden'`. The generated hooks expect the default output paths. If the build runs directly, run the upload explicitly afterwards.

In CI, store a project upload token from **Project settings → Upload tokens** as the secret `ERRTAP_AUTH_TOKEN`. Never prefix it with `NEXT_PUBLIC_`, `VITE_` or `EXPO_PUBLIC_`. For self-hosting, export `ERRTAP_ENDPOINT` with the trusted origin matching your DSN. Use HTTPS except on loopback. Only the process environment can supply these two values. Bare ingest keys require an endpoint and work outside `init`. Local map checks and uploads use the paired credential when no CI token is set. Deployment markers always need an explicit CI token.

For a Next.js app with the generated hook, export the public DSN and use a unique build identifier before compiling. For Vite, use the Vite variables from the table.

```sh
export NEXT_PUBLIC_ERRTAP_RELEASE="$(git rev-parse HEAD)"
npm run build
npx @errtap/cli@0.3.1 doctor --release "$NEXT_PUBLIC_ERRTAP_RELEASE"
```

For a custom pipeline, pick the command that matches your build. Use the same release value you pass to the runtime SDK.

```sh
npx @errtap/cli@0.3.1 sourcemaps upload dist --release "$ERRTAP_RELEASE" --dry-run
npx @errtap/cli@0.3.1 sourcemaps upload dist --release "$ERRTAP_RELEASE" --delete
npx @errtap/cli@0.3.1 sourcemaps upload .next --platform next --delete
npx @errtap/cli@0.3.1 sourcemaps upload build/index.map --bundle index.android.bundle --release "$ERRTAP_RELEASE"
```

- Dry runs list the runtime filenames, validate map structure and check batch sizes without network requests or deletion. The API performs the final map parsing.
- The CLI matches chunks by sourceMappingURL, existing debug ID or filename. The worker still needs a release and runtime filename. Outside Next.js, keep basenames unique within a release. Next.js server maps use paths under `.next/server`. Use the composed Hermes map for React Native.
- Each request carries up to 50 maps and 10 MiB of encoded JSON. If a request fails, earlier batches may already be stored. Rerun with the same release and files to replace them.
- `--delete` removes directory maps only after every batch is acknowledged. Point it at public build output or `.next`. It preserves Next.js server maps. Single-file uploads never delete the input. **Block deployment on failure** to avoid publishing source files.
- `doctor` verifies the DSN and any supplied token against the same project without sending events. An explicit `--release` requires the token and a nonzero map count. To verify the actual SDK and line mapping, trigger a controlled error in a local or staging app and inspect its stored stack in Issues.

## Mark a deployment

After a successful deployment, projects with release health can record it separately. Map uploads work on every plan. Recording a deployment is optional.

```sh
npx @errtap/cli@0.3.1 releases deploy --environment staging --release "$ERRTAP_RELEASE"
```

Pass `--deployment-id` or set `DEPLOYMENT_ID` on servers supporting deployment receipts. Reuse that ID only for retries of the same deployment.
