<p align="center">
  <a href="https://www.errtap.com"><img src="https://raw.githubusercontent.com/ErrTap/errtap-sdks/main/assets/errtap.png" width="88" height="88" alt="ErrTap"></a>
</p>

# ErrTap CLI

[![npm version](https://img.shields.io/npm/v/@errtap/cli.svg)](https://www.npmjs.com/package/@errtap/cli)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Set up ErrTap in a Next.js, Vite, Node.js or Expo app with one command. The CLI installs the right package, connects your app to a project and can upload source maps on every build.

- Package: [`@errtap/cli`](https://www.npmjs.com/package/@errtap/cli) (source v0.3.2)
- Docs: [docs.errtap.com/cli](https://docs.errtap.com/cli)

## Requirements

Node.js 22.12 or later, whichever package manager you use.

## Run from the app directory

Run it next to your app's `package.json`. In a monorepo, that is the folder of the app you want to connect.

| Package manager | Start setup |
| --- | --- |
| npm | `npx @errtap/cli@latest init` |
| pnpm | `pnpm --package=@errtap/cli@latest dlx errtap init` |
| Yarn 2+ | `yarn dlx -p @errtap/cli@latest errtap init` |
| Yarn Classic | `npx @errtap/cli@latest init --package-manager yarn` |
| Bun | `bunx --package @errtap/cli@latest errtap init` |

The wizard has four steps:

1. **Confirm your framework.** The CLI selects the one it found.
2. **Review the changes.** Choose **View diff** to see every line. Nothing is written before you agree.
3. **Sign in and pick a project.** Your browser opens [app.errtap.com/cli](https://app.errtap.com/cli). Sign in if you aren't already, enter the code from your terminal and approve. New to ErrTap? [Create an account](https://app.errtap.com/signup) first.
4. **Check it.** Run `npx @errtap/cli@latest doctor`, then `npx @errtap/cli@latest test` to send one test error.

You need to be an owner, admin or developer of the project. Codes expire after ten minutes. Only enter a code that you can see in your own terminal.

The CLI saves your DSN in `.env.local`. Set the same variable in your hosting provider.

## Commands

| Command | What it does | Needs you to sign in? |
| --- | --- | --- |
| `init` | Sets up an app, or upgrades one that already uses ErrTap | Yes, unless you pass a DSN |
| `upgrade` | Upgrades ErrTap packages and leaves your code alone | No |
| `login` | Connects a project without changing your SDK setup | Yes |
| `logout` | Forgets the upload credential saved for this app | No |
| `status` | Shows how the app is set up. Works offline | No |
| `doctor` | Checks versions, keys and source maps, with a fix for each problem | No |
| `test` | Sends one test error. It counts as one event and can trigger alerts | No |
| `open` | Opens the dashboard. `open docs` opens the docs | No |
| `sourcemaps upload` | Uploads source maps | No, but needs an upload token or a saved credential |
| `releases deploy` | Marks a deployment | No, but needs an upload token |

Add `--json` to `status` or `doctor` in scripts, and `--help` to any command to see its options.

## Skip the questions

Preview first. This writes nothing and contacts nobody.

```sh
npx @errtap/cli@latest init --no-wizard --platform vite --sourcemaps --dry-run
```

Then run it with `ERRTAP_DSN` set in your shell:

```sh
npx @errtap/cli@latest init --no-wizard --platform vite --sourcemaps --install
```

## Upgrade an existing installation

```sh
npx @errtap/cli@latest upgrade --dry-run
```

Run it again without `--dry-run` to apply. For Next.js, add `--sourcemaps` to include maps for server code. If the install fails, the CLI puts your files back. [Upgrade guide](https://docs.errtap.com/cli#upgrade-an-existing-installation)

## Build and upload

In CI, save an upload token from **Project settings → Upload tokens** as `ERRTAP_AUTH_TOKEN`. It is a **secret**, so never give it a `NEXT_PUBLIC_`, `VITE_` or `EXPO_PUBLIC_` prefix. Use the same release for the build and the upload.

```sh
npx @errtap/cli@latest sourcemaps upload dist --release "$ERRTAP_RELEASE" --dry-run
npx @errtap/cli@latest sourcemaps upload dist --release "$ERRTAP_RELEASE" --delete
```

`--delete` removes the public maps after every upload succeeds. **Stop the deployment if an upload fails,** or visitors could download your source code. [Source map commands](https://docs.errtap.com/cli#upload-source-maps)

## Mark a deployment

Run this after the new version is live. It needs the Pro plan or higher.

```sh
npx @errtap/cli@latest releases deploy --environment production --release "$ERRTAP_RELEASE" --deployment-id "$DEPLOYMENT_ID"
```

Reuse a deployment ID only when you retry the same deployment.

## Get help

- [Troubleshooting](https://docs.errtap.com/troubleshooting): nothing arrives, unreadable stack traces, `401` and `429`
- [Report a bug or request a feature](https://github.com/ErrTap/errtap-sdks/issues). Include the SDK version and a small example, without your keys.
- Security problem? Email [security@errtap.com](mailto:security@errtap.com) privately.

## License

[MIT](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)
