# ErrTap SDK release runbook

Use the tested commit on `ErrTap/observer-app` main. A push there runs app CI and syncs public SDK mirrors. The package releases below are separate, manual steps. Run all shell blocks from the monorepo root. Stop on any failed check. Keep the terminal in the same checkout throughout.

## Release inventory

| Registry | Package | Previous | Prepared | Why upgrade |
|---|---|---|---|---|
| Packagist | errtap/laravel | v0.3.0 | v0.4.0 | Environment-aware queue control, payload limits, HTTP and query timings |
| npm | @errtap/browser | 0.5.0 | 0.6.0 | React component stacks, sessions and breadcrumbs |
| npm | @errtap/node | 0.4.1 | 0.5.0 | Request isolation, server timings and cron check-ins |
| npm | @errtap/nestjs | 0.4.1 | 0.5.0 | Request IDs in the exception filter and Node 0.5 integration |
| npm | @errtap/next | 0.5.2 | 0.6.0 | Client and server integrations, React diagnostics and request tracing |
| npm | @errtap/react-native | 0.4.1 | 0.5.0 | Sessions, buffering and improved fatal reporting |
| NuGet | ErrTap | 0.2.1 | 0.3.0 | Request timing, Activity correlation and metadata limits |

Versions are already set. Do not bump them again during this release. All SDKs send their name and version on errors and logs. Opt-in session and span records count as logs. See [the SDK feature table](README.md). Roll out the API first, including environment-scoped queue commands and cron run statuses.

## 1. Preflight

Check that the **CI / Deploy backend** and **Sync SDK mirrors** workflows succeeded for the intended commit. Use Node 24.9+, PHP 8.1+ with curl and mbstring, Composer and the .NET 8 SDK. Use a full Git checkout for the Laravel subtree split. Start with a clean checkout. The commands below only build, validate and inspect packages.

```bash
git fetch origin main --tags
git status --short
test -z "$(git status --porcelain)"
release_sha=$(git rev-parse HEAD)
test "$release_sha" = "$(git rev-parse origin/main)"
npm ci
npm run test:sdk
npm ls @errtap/browser @errtap/node @errtap/nestjs @errtap/next @errtap/react-native
composer validate --strict sdk/sdk-laravel-php/composer.json
php sdk/sdk-laravel-php/tests/check.php
dotnet run --project sdk/sdk-dotnet-tests/ErrTap.TransportTests.csproj
dotnet pack sdk/sdk-dotnet/ErrTap.csproj -c Release -o "$(mktemp -d)"
npm whoami
for name in browser node nestjs next react-native; do
  npm view "@errtap/$name" version
  npm publish -w "@errtap/$name" --access public --dry-run
done
curl -fsS https://repo.packagist.org/p2/errtap/laravel.json | node -pe 'JSON.parse(require("fs").readFileSync(0)).packages["errtap/laravel"][0].version'
curl -fsS https://api.nuget.org/v3-flatcontainer/errtap/index.json
```

If a prepared version is already live, compare its contents and skip that package if they match. Otherwise prepare a fresh version in a reviewed commit. Never overwrite an existing version or move a published tag. Sign into npm with the account that owns the ErrTap scope and have two-factor verification ready.

## 2. Laravel first

Use the mirror workflow for updates to each mirror’s main branch. Check that the split commit matches the public Laravel mirror, then push **only the version tag**. This triggers Packagist. The Composer manifest deliberately has no version field.

```bash
laravel_repo=https://github.com/ErrTap/errtap-laravel.git
laravel_sha=$(git subtree split --prefix=sdk/sdk-laravel-php "$release_sha")
mirror_sha=$(git ls-remote "$laravel_repo" refs/heads/main | cut -f1)
test -n "$laravel_sha" && test "$laravel_sha" = "$mirror_sha" && \
  git push "$laravel_repo" "$laravel_sha:refs/tags/v0.4.0"
composer show --all errtap/laravel 0.4.0
```

If the mirror is behind, rerun **Sync SDK mirrors** on the matching main commit. If the correct tag exists but Composer cannot find it, check the Packagist webhook. Upgrade one staging Laravel app first. Refresh config, restart long-running workers, confirm each worker has the correct `ERRTAP_ENV` and verify command polling in that environment. A legacy worker might still send queue telemetry while failing to claim commands.

## 3. npm packages

Publish the two base packages, then confirm the registry serves each version. The wrappers depend on them.

```bash
npm publish -w @errtap/browser --access public
npm publish -w @errtap/node --access public
npm view @errtap/browser@0.6.0 version
npm view @errtap/node@0.5.0 version
```

Only after both checks succeed, publish the remaining packages.

```bash
npm publish -w @errtap/nestjs --access public
npm publish -w @errtap/next --access public
npm publish -w @errtap/react-native --access public
for name in browser node nestjs next react-native; do
  npm view "@errtap/$name@latest" version dependencies
done
```

Confirm Next resolves browser ^0.6.0 and Node ^0.5.0. NestJS requires Node SDK ^0.5.0. Confirm the Node package includes `request.js` and React Native includes `telemetry.js`.

## 4. NuGet

Check the trusted publishing policy for owner `ErrTap`, repository `observer-app`, workflow `publish-nuget.yml` and environment `nuget`. The repo secret `NUGET_USER` must match the NuGet profile. This push triggers **Publish .NET SDK to NuGet** through GitHub OIDC. Approve the environment if configured.

```bash
test -n "$release_sha" && git tag dotnet-v0.3.0 "$release_sha" && git push origin refs/tags/dotnet-v0.3.0
curl -fsS https://api.nuget.org/v3-flatcontainer/errtap/index.json
```

Wait for the successful workflow and NuGet indexing. If the job failed before publishing, fix the configuration and rerun the tagged job.

## 5. Consumer verification and rollback

Install each exact prepared version in a disposable or staging consumer. Pre-1.0 caret ranges may require an explicit upgrade. Keep a copy of the previous lockfile.

1. Send a staging error and log. Confirm they appear in the intended project and environment, including SDK identity, matching release, and request or trace ID. An ingest acceptance alone is insufficient.
2. Check a mapped React exception with the matching release and upload token. Keep upload tokens and heartbeat URLs server-side.
3. Opt into sessions on one staging client. Confirm a session log and a fatal event share an ID. For server timings, verify a named HTTP span and database span. Monitor log rate limits before expanding.
4. On an isolated staging cron monitor, send a start and completion with the same run ID. Check status and duration. Verify the Laravel control environment independently.
5. If a regression occurs, pause subsequent packages and pin the previous working package and lockfile in affected consumers. Roll back related wrappers and their base SDKs together. Keep legacy Laravel queue control disabled until a compatible agent is available. Restart workers and redeploy consumers. Ship corrected versions through a new commit and new tags.

For future versions, update package manifests, matching identity constants, wrapper ranges, application dependencies, and SDK docs together. Run `node sdk/sync.mjs`, `npm install --package-lock-only --ignore-scripts`, tests and dry-runs before committing.

## Maintaining source sync

Run **Sync SDK mirrors** on main to repeat the source sync. The two jobs independently split the Git history, fast-forward only the target main branch and compare commit IDs. They never push release tags. A non-fast-forward rejection requires reviewing changes made directly to the public repository.

| Destination | Repository secret in ErrTap/observer-app |
| --- | --- |
| ErrTap/errtap-sdks | `SDKS_MIRROR_DEPLOY_KEY` |
| ErrTap/errtap-laravel | `LARAVEL_MIRROR_DEPLOY_KEY` |

To rotate credentials, create a separate Ed25519 pair per destination. Register each public key as a write-enabled [deploy key](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys) on its destination. Store the corresponding private key, including line breaks, in the named Actions secret on the source repository. Verify the new workflow before retiring the replaced key. If GitHub changes its host key, confirm the replacement against [GitHub's published fingerprints](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints) before updating the pin.
