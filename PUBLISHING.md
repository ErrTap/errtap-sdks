# ErrTap SDK release runbook

## Releases verified on 29 December 2026

| Package | Previous | Published | Changes |
|---|---|---|---|
| @errtap/cli | 0.3.2 | 0.3.3 | `errtap upgrade` finds @errtap/vue, @errtap/nuxt and @errtap/fastify |

## Releases verified on 28 December 2026

| Package | Previous | Published | Changes |
|---|---|---|---|
| @errtap/browser | 0.6.4 | 0.6.5 | Mask nested credentials by default, including fields added in callbacks |
| @errtap/node, @errtap/nestjs | 0.5.4 | 0.5.5 | Default to field masking on the server |
| @errtap/next | 0.7.2 | 0.7.3 | Require the updated browser and server clients |
| @errtap/react-native | 0.5.6 | 0.5.7 | Mask common secret fields by default |
| @errtap/vue, @errtap/nuxt, @errtap/fastify | 0.1.0 | 0.1.1 | Require clients that mask by default |
| ErrTap and all nine .NET integrations | 0.5.0 | 0.5.1 | Enable credential masking by default and raise the Newtonsoft.Json and OpenTelemetry dependency minimums |
| errtap/laravel | 0.6.1 | 0.6.2 | Mask common credential fields before and after event filters by default |
| github.com/ErrTap/errtap-sdks/sdk-go | 0.3.1 | 0.4.0 | Add request spans, nested spans and trace propagation. Shorter README and runnable examples |
| ErrTap (.NET) | 0.3.3 | 0.4.0 | Report crashes, unobserved tasks and `ILogger` errors, and add the signed-in user's ID. A minor version because upgraded apps report more by default |
| ErrTap (.NET) | 0.4.0 | 0.5.0 | Report a log line once when it arrives through `ILogger` and a logging library, create one issue for a failed Quartz job, and leave ErrTap's own requests out of OpenTelemetry traces |
| ErrTap.Serilog, ErrTap.NLog, ErrTap.Log4Net, ErrTap.EntityFrameworkCore, ErrTap.OpenTelemetry, ErrTap.AspNetCore.Grpc, ErrTap.Hangfire, ErrTap.Quartz, ErrTap.Quartz3 | New | 0.5.0 | First release. They share the version of `ErrTap` |

## Releases verified on 27 December 2026

| Package | Previous | Published | Changes |
|---|---|---|---|
| @errtap/browser | 0.6.3 | 0.6.4 | Wait for active sends during `flush()` and keep shared objects in metadata |
| @errtap/node | 0.5.3 | 0.5.4 | The same delivery fixes, and leave crash handling to Node when reporting is disabled |
| @errtap/nestjs | 0.5.3 | 0.5.4 | Report upstream 4xx errors that NestJS answers with 500 and require Node SDK ^0.5.4 |
| @errtap/next | 0.7.1 | 0.7.2 | Require Browser ^0.6.4 and Node SDK ^0.5.4 |
| @errtap/react-native | 0.5.5 | 0.5.6 | Wait for active sends during `flush()` and keep shared objects in metadata |
| @errtap/cli | 0.3.1 | 0.3.2 | Shorter README. No change to the commands |
| errtap/laravel | 0.6.0 | 0.6.1 | Bound synchronous worker requests and query tracking |
| github.com/ErrTap/errtap-sdks/sdk-go | 0.3.0 | 0.3.1 | Shorter README. No change to the API |
| ErrTap (.NET) | 0.3.2 | 0.3.3 | Keep logs with exceptions or non-finite numbers and separate canceled requests from server errors |
| @errtap/next | 0.7.0 | 0.7.1 | Keep route paths for repeated browser chunk names, bound map upload memory and fail the build on incomplete uploads or cleanup errors |
| @errtap/cli | 0.3.0 | 0.3.1 | Share Next.js map handling and detect the default Webpack compiler in Next.js 15 during setup |
| errtap/laravel | 0.5.0 | 0.6.0 | Report recognized exception causes and omit original exception and queue failure text by default |
| github.com/ErrTap/errtap-sdks/sdk-go | 0.2.0 | 0.3.0 | Classify wrapped errors and panics and omit their original text by default |

## Releases verified on 26 December 2026

| Package | Previous | Published | Changes |
|---|---|---|---|
| errtap/laravel | 0.4.4 | 0.5.0 | Capture throw sites, controller actions, route templates and failed job context |
| github.com/ErrTap/errtap-sdks/sdk-go | 0.1.0 | 0.2.0 | Report capture and panic locations, route templates and worker context. Omit raw paths |
| errtap/laravel | 0.4.3 | 0.4.4 | Skip paused logs and prioritize exceptions during deferred delivery |
| @errtap/browser | 0.6.2 | 0.6.3 | Clear rejected feedback links and prioritize errors in the offline buffer |
| @errtap/node | 0.5.2 | 0.5.3 | Reserve capacity for a fatal report under load |
| @errtap/nestjs | 0.5.2 | 0.5.3 | Report the wrapper version separately and require Node SDK ^0.5.3 |
| @errtap/next | 0.6.2 | 0.6.3 | Report the wrapper version separately and require Browser ^0.6.3 and Node SDK ^0.5.3 |
| @errtap/react-native | 0.5.4 | 0.5.5 | Preserve saved crashes during congestion and isolate legacy retry delays |
| ErrTap (.NET) | 0.3.1 | 0.3.2 | Flush on host shutdown and preserve exceptions when formatting fails |

## Patch released after that

| Package | Previous | Published | Changes |
|---|---|---|---|
| @errtap/next | 0.6.3 | 0.6.4 | Store Turbopack source maps under their chunk name |

## Next.js server maps released on 26 December 2026

| Package | Previous | Published | Changes |
|---|---|---|---|
| @errtap/next | 0.6.4 | 0.7.0 | Upload server source maps. A minor version because the upload now includes server source |

## 1. Verify and publish

The tables above list confirmed publications. Run `bash scripts/publish-sdk-patches.sh --verify` to check whether every target in the current release is live. For the next release, update the targets and package fingerprints first. Run only one publisher at a time. Wait for each npm approval and indexing before continuing. A successful upload can remain pending until you approve the release in your browser.

Use a clean, full checkout of the tested monorepo commit after CI and the source mirrors pass. You need Node 24 (24.9 or later, `nvm use`; other majors compress the archives differently and change the fingerprints), PHP, Composer, .NET 8, GitHub push access and the npm publisher account. The NuGet workflow uses the repository's existing trusted publishing policy. The app deployment and mirror sync publish no packages.

```bash
npm ci
bash scripts/publish-sdk-patches.sh --check
npm whoami --registry=https://registry.npmjs.org/ || npm login --registry=https://registry.npmjs.org/
bash scripts/publish-sdk-patches.sh --publish
bash scripts/publish-sdk-patches.sh --verify
```

Only `--publish` writes to remotes. The script checks the full train before the first release. It pushes the Laravel tag to the standalone repository, verifies the Packagist commit, then publishes browser, Node, NestJS, Next.js, React Native, Vue, Nuxt and Fastify in order. Every npm archive is packed, checked and compared against registry integrity before advancing. Finally the monorepo tag `dotnet-v0.5.1` starts the NuGet workflow and the script waits for indexing.

If approval, indexing or authentication interrupts the run, inspect the registry and GitHub Actions. Finish any requested npm approval. Rerun from the same checkout. Existing releases with matching contents are skipped. Never move a published tag. If the NuGet tag exists and the workflow failed, repair the failure and rerun the original workflow on the release tag. Inspect package contents on a mismatch and use a new reviewed version for corrections.

## 2. Check consumers

Install the published versions above in a disposable or staging consumer. Save its previous lockfile. Keep synthetic events out of production.

1. Check SDK identity, release and environment on an error and log in the intended project. Confirm both records in the dashboard after worker processing.
2. Run two simultaneous server requests through `withRequest` or `requestMiddleware`. Await each capture, then verify feedback attaches only within that request. Outside a scope, supply an explicit event ID if linking is required. Verify feedback URLs exclude query and fragment data.
3. Enable `bufferOffline` and `deliveryStats` on a test client. Simulate a short 429 with a local transport stub. Call `flush()` after the delay, check the original keys and inspect `getDeliveryStats()`. Counters are local and do not use quota. Check React Native storage on a second launch.
4. If a regression appears, pause further publication and pin the previous versions and lockfile. Roll back the wrappers and base SDKs together, rebuild and redeploy consumers. Release corrections under fresh versions.

## 3. Update the dashboard and guides after publication

1. Check the stable version on npm, Packagist, NuGet or the Go module proxy and verify a clean install outside the workspace. Check wrapper dependency ranges on the registry.
2. In the application repository, update `backend/src/sdk-versions/published.ts` and the expected offline versions and commands in `sdk-versions.service.spec.ts`. Only include releases that consumers can install.
3. Run `npm run docs:sdks` from the repository root. After every SDK update or publication, update the package README, `sdk/README.md` and the root `README.md`. Review the generated versions and commands, then update examples, dependency notes and feature minimums in the READMEs and guide. Update the changelog and this release record.
4. Run `npm run verify:sdks`, `npm run check` and `npm run build -w frontend`. The SDK tests fail if generated installation instructions drift from the catalog.
5. Push the changes to main. Verify the app deployments and source mirrors, then compare Project settings → Install SDK and the published guides with the registries. The mirror workflows update source only. Documentation edits do not require republishing packages.

## Ruby gem

The version of `errtap` for Ruby is in `sdk/sdk-ruby/lib/errtap/version.rb`. From a tested checkout of main:

```bash
cd sdk/sdk-ruby
ruby test/errtap_test.rb
gem build errtap.gemspec
gem push errtap-<version>.gem
```

RubyGems only accepts it from an account with two-factor authentication. Then install it in an app outside this repository, check that a test error arrives, then update `published.ts` and run `npm run docs:sdks`.

Events carry the SDK name `errtap-ruby`, because the .NET package is also called ErrTap.

## Go module

Verified `github.com/ErrTap/errtap-sdks/sdk-go@v0.4.0` on 28 December 2026. The module uses the public SDK mirror. For each release, check existing tags and Go proxy versions, update `Version` in `sdk/sdk-go/errtap.go`, and run `go vet ./...` and `go test -race ./...` in that directory.

After CI and mirror sync, compare `git subtree split --prefix=sdk HEAD` with the public mirror commit. Tag that tested mirror commit as `sdk-go/vX.Y.Z`. Never move an existing release tag. In a fresh module, run `go get github.com/ErrTap/errtap-sdks/sdk-go@vX.Y.Z` with the public Go proxy and checksum database. Check the downloaded source and compile the dashboard example before advancing the published catalog.

## Python package

The version of `errtap` for Python is `__version__` in `sdk/sdk-python/errtap/__init__.py`. From a tested checkout of main:

```bash
cd sdk/sdk-python
python -m unittest discover -s tests
uv build
uv publish
```

PyPI only accepts an API token: enter `__token__` as the username and the token as the password. Then install it in an app outside this repository, check that a test error arrives, then update `published.ts` and run `npm run docs:sdks`.

Events carry the SDK name `errtap-python`, because the .NET package is also called ErrTap.

## CLI release

Verified [`@errtap/cli@0.3.3`](https://www.npmjs.com/package/@errtap/cli/v/0.3.3) on 29 December 2026. The registry integrity matched an archive packed from the release commit with Node.js 24. The same files packed with Node.js 26 have another hash, so pack with the version in `.nvmrc` before you compare. The published CLI upgraded Vue, Nuxt and Fastify apps from `^0.1.0` to `^0.1.1`.

Verified [`@errtap/cli@0.3.2`](https://www.npmjs.com/package/@errtap/cli/v/0.3.2) on 27 December 2026. The registry integrity matched the reviewed archive.

Verified [`@errtap/cli@0.3.1`](https://www.npmjs.com/package/@errtap/cli/v/0.3.1) and [`@errtap/next@0.7.1`](https://www.npmjs.com/package/@errtap/next/v/0.7.1) on 27 December 2026. The public archives matched the tested packages byte for byte. A clean installation enabled Next.js 15 server maps and kept separate paths for repeated browser chunk names.

Verified [`@errtap/cli@0.3.0`](https://www.npmjs.com/package/@errtap/cli/v/0.3.0) on 26 December 2026. The packed archive passed the CLI specs on Node.js 22, 24 and 26. The registry integrity matched the tested archive. An interrupted install restored the manifest and lockfile.

Verified [`@errtap/cli@0.2.0`](https://www.npmjs.com/package/@errtap/cli/v/0.2.0) on 26 December 2026. A clean registry install upgraded an existing Next.js app from `^0.6.4` to `^0.7.0` and reused its uploader. Repeat the upgrade and check for a clean diff before promoting a new CLI.

Verified [`@errtap/cli@0.1.0`](https://www.npmjs.com/package/@errtap/cli/v/0.1.0) on 26 December 2026. The published archive installs `@errtap/next@^0.7.0` for new Next.js integrations. Existing SDK dependencies are preserved.

Pack with `npm pack -w @errtap/cli --json` and publish the tested archive with `npm publish ./errtap-cli-<version>.tgz --access public`. Verify the archive integrity against `npm view @errtap/cli@latest dist.integrity` and install it in a fresh consumer before updating `CLI_PACKAGE` and the installation page.

Release `@errtap/cli` independently of the runtime SDK patch train. Apply the `SOURCEMAP` key migration, deploy the API with the credential checks and device pairing routes, then deploy the dashboard with `/cli`. Verify browser approval and denial before publishing. Run `npm run test:sdk`, then `npm pack -w @errtap/cli --dry-run` and test a real archive in a disposable app using the [CLI guide](./sdk-cli). Verify a stored, mapped event for the app release before promoting it. The CLI reports no runtime SDK identity and stays outside the dashboard runtime version catalog.

The Next.js uploader shares map pairing code with the CLI. Run `node sdk/sync.mjs` after changing the Next.js map helpers and check that the CLI archive contains `src/link.mjs`.

## Vue, Nuxt and Fastify packages

`@errtap/vue`, `@errtap/nuxt` and `@errtap/fastify` build on `@errtap/browser` and `@errtap/node`. Publish those first if a release needs both. From a tested checkout of main, signed in to the npm publisher account:

```bash
npm publish -w @errtap/vue -w @errtap/nuxt -w @errtap/fastify --access public
```

npm asks you to approve it in the browser, and can take a few minutes to list a new package. Then install each one in an app outside this repository, check that a test error arrives, add its integrity to `scripts/sdk-artifacts.json`, update `published.ts` and run `npm run docs:sdks`. Update the install line in the package README by hand.

They report as `@errtap/browser` and `@errtap/node`, so SDK health shows those packages. To give them their own name there, add it to `sdk/sdk-js/browser.js` and `sdk/sdk-js/node.js`, then release the base packages.

## Future releases

For future npm changes, check live versions first. Update identity constants, manifests, wrapper ranges, application dependencies and SDK docs together. Run `node sdk/sync.mjs`, `npm install --package-lock-only --ignore-scripts`, tests and dry-runs. Update the runbook inventory and version checks together. Only published versions belong in the API registry fallback.

For a **future Laravel release**, validate the Composer manifest and run `php sdk/sdk-laravel-php/tests/check.php`. Keep the Composer version unset. Compare the tested `git subtree split --prefix=sdk/sdk-laravel-php HEAD` commit with the public Laravel mirror main branch before tagging. After confirming a new unpublished version, use the Bash and zsh safe refspec `"${laravel_sha}:refs/tags/${laravel_tag}"` to push only the new tag to the standalone repository. Verify Packagist indexing before upgrading workers.

For a **future .NET release**, increment the version in `ErrTap.csproj`, run `dotnet run --project sdk/sdk-dotnet-tests/ErrTap.TransportTests.csproj` and inspect `dotnet pack sdk/sdk-dotnet/ErrTap.csproj -c Release`. A new `dotnet-v<version>` tag on the tested monorepo commit triggers `publish-nuget.yml` with trusted publishing. Verify NuGet indexing before upgrading consumers.

The same tag also publishes every package in `sdk-dotnet-integrations/`, with the version from `ErrTap.csproj`. Run `dotnet run --project sdk/sdk-dotnet-integrations-tests/All` and `dotnet run --project sdk/sdk-dotnet-integrations-tests/Quartz3` first. The nuget.org trusted publishing policy covers `ErrTap` and `ErrTap.*`, so a new package needs a name that starts with `ErrTap.`.

## Maintaining source sync

Run **Sync SDK mirrors** on main to repeat the source sync. The two jobs independently split the Git history, fast-forward only the target main branch and compare commit IDs. They never push release tags. A non-fast-forward rejection requires reviewing changes made directly to the public repository.

| Destination | Repository secret in ErrTap/observer-app |
| --- | --- |
| ErrTap/errtap-sdks | `SDKS_MIRROR_DEPLOY_KEY` |
| ErrTap/errtap-laravel | `LARAVEL_MIRROR_DEPLOY_KEY` |

To rotate credentials, create a separate Ed25519 pair per destination. Register each public key as a write-enabled [deploy key](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys) on its destination. Store the corresponding private key, including line breaks, in the named Actions secret on the source repository. Verify the new workflow before retiring the replaced key. If GitHub changes its host key, confirm the replacement against [GitHub's published fingerprints](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints) before updating the pin.
