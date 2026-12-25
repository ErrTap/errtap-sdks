# ErrTap SDK release runbook

## Laravel 0.4.2 and React Native 0.5.3

These source patches protect callback output in Laravel and validate React Native destinations. The [install table](README.md) tracks releases verified on the public registries. The individual package READMEs identify the source version and install the latest available release. Confirm the [source mirrors](https://github.com/ErrTap/observer-app/actions/workflows/sync-sdk-mirrors.yml) have synced.

Run these commands in the application repository with Node 24.9+, PHP, Composer, GitHub write access to the Laravel mirror and an npm session for the ErrTap scope. The first block makes no release.

```bash
git switch main
git pull --ff-only origin main
npm ci
bash scripts/publish-sdk-patches.sh --check
```

The second command **publishes**. It checks the mirror and packages, pushes only the Laravel tag, verifies Packagist indexing and the source commit, publishes the React Native tarball and verifies its npm integrity. It never moves an existing tag. Complete any npm approval in your browser.

```bash
bash scripts/publish-sdk-patches.sh --publish
```

If a registry is still indexing, wait and recheck before retrying. The same command skips matching live artifacts. If npm has a pending approval, check `npm stage list @errtap/react-native` first. Keep the printed tarball for verification. After both releases, follow section 4. A scheduled check flags registry drift independently of app deployment.

## Previous release record

The following commands document the earlier five-package release. Do not run them for the two patches above.

| Package | Previous | Published | Changes |
|---|---|---|---|
| @errtap/browser | 0.6.0 | 0.6.1 | Feedback URL privacy, offline queue and local delivery counters |
| @errtap/node | 0.5.0 | 0.5.1 | Request-scoped feedback, URL privacy, queue and counters |
| @errtap/nestjs | 0.5.0 | 0.5.1 | Requires Node SDK ^0.5.1 and exports counters |
| @errtap/next | 0.6.0 | 0.6.1 | Requires browser ^0.6.1 and Node SDK ^0.5.1 on their respective runtimes |
| @errtap/react-native | 0.5.0 | 0.5.1 | Retry windows, persistent fatal reporting and local delivery counters |

## 1. Verify and pack

Wait for **CI / Deploy backend** and **Sync SDK mirrors** on the intended main commit. Use Node 24.9+ and a clean checkout of `ErrTap/observer-app`. Start at the monorepo root and keep the same Bash or zsh terminal open. Sign in to the npm account that owns the ErrTap scope and have two-factor verification ready. Stop on any failure.

```bash
packed=$(mktemp -d)
(
  set -eu
  test -d "$packed"
  git fetch origin main
  test -z "$(git status --porcelain)"
  test "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)"
  npm ci
  npm run test:sdk
  npm ls @errtap/browser @errtap/node @errtap/nestjs @errtap/next @errtap/react-native
  npm whoami --registry=https://registry.npmjs.org/
  for name in browser node nestjs next react-native; do
    npm view "@errtap/${name}" version --registry=https://registry.npmjs.org/
    npm pack -w "@errtap/${name}" --pack-destination "$packed" --json > "$packed/${name}.json"
    file=$(node -p "require(process.argv[1])[0].filename" "$packed/${name}.json")
    npm publish "$packed/$file" --access public --dry-run --registry=https://registry.npmjs.org/
  done
)
```

Inspect each dry-run file list. Node must include `request.js`, `scope.js` and the request types. React Native needs `telemetry.js`. Install all five local tarballs together in a disposable consumer and test the intended imports before continuing.

## 2. Publish the checked tarballs

The following block **publishes to npm**. It verifies the base packages before proceeding to the wrappers. On a partial release, rerun this block with the same tarballs. A matching live version is skipped. Any other unexpected version or integrity mismatch stops the release. Never overwrite a release or move a published tag.

```bash
(
  set -eu
  test -d "$packed"
  registry=https://registry.npmjs.org/
  publish_errtap_patch() {
    pkg="@errtap/${1}"
    archive="$packed/errtap-${1}-${3}.tgz"
    expected=$(node -p "require(process.argv[1])[0].integrity" "$packed/${1}.json")
    actual=$(node -p "'sha512-' + require('node:crypto').createHash('sha512').update(require('node:fs').readFileSync(process.argv[1])).digest('base64')" "$archive")
    test "$actual" = "$expected"
    live=$(npm view "$pkg" version --registry="$registry")
    if test "$live" = "$2"; then
      npm publish "$archive" --access public --registry="$registry"
    elif test "$live" != "$3"; then
      echo "Unexpected version of $pkg ($live). Stop and review." >&2
      exit 1
    fi
    remote=$(npm view "${pkg}@${3}" dist.integrity --registry="$registry")
    test "$remote" = "$expected"
    npm view "${pkg}@${3}" version dependencies --registry="$registry"
  }
  publish_errtap_patch browser 0.6.0 0.6.1
  publish_errtap_patch node 0.5.0 0.5.1
  publish_errtap_patch nestjs 0.5.0 0.5.1
  publish_errtap_patch next 0.6.0 0.6.1
  publish_errtap_patch react-native 0.5.0 0.5.1
)
```

If npm stages an upload for approval, check `npm stage list` and complete approval before continuing. If a registry lookup fails immediately after publishing, wait for indexing and recheck the exact version and integrity. Resolve any discrepancy before proceeding. If an artifact differs, prepare a fresh version in a reviewed commit.

## 3. Verify staging and roll back if needed

Install the exact versions above in a disposable or staging consumer. Save its previous lockfile. Keep synthetic events out of production.

1. Check SDK identity, release and environment on an error and log in the intended project. Confirm both records in the dashboard after worker processing.
2. Run two simultaneous server requests through `withRequest` or `requestMiddleware`. Await each capture, then verify feedback attaches only within that request. Outside a scope, supply an explicit event ID if linking is required. Verify feedback URLs exclude query and fragment data.
3. Enable `bufferOffline` and `deliveryStats` on a test client. Simulate a short 429 with a local transport stub. Call `flush()` after the delay, check the original keys and inspect `getDeliveryStats()`. Counters are local and do not use quota. Check React Native storage on a second launch.
4. If a regression appears, pause further publication and pin the previous versions and lockfile. Roll back the wrappers and base SDKs together, rebuild and redeploy consumers. Release corrections under fresh versions.

## 4. Update the dashboard and guides after publication

1. Check the stable version on npm, Packagist or NuGet and verify a clean install outside the workspace. Check wrapper dependency ranges on the registry.
2. In the application repository, update `backend/src/sdk-versions/published.ts` and the expected offline versions and commands in `sdk-versions.service.spec.ts`. Only include releases that consumers can install.
3. Run `npm run docs:sdks` from the repository root. Review the generated guide and README changes, including any dependency notes and feature minimums. Update the changelog and this release record.
4. Run `npm run verify:sdks`, `npm run check` and `npm run build -w frontend`. The SDK tests fail if generated installation instructions drift from the catalog.
5. Push the changes to main. Verify the app deployments and source mirrors, then compare Project settings → Install SDK and the published guides with the registries. The mirror workflows update source only. Documentation edits do not require republishing packages.

## Future releases

For future npm changes, check live versions first. Update identity constants, manifests, wrapper ranges, application dependencies and SDK docs together. Run `node sdk/sync.mjs`, `npm install --package-lock-only --ignore-scripts`, tests and dry-runs. Update the runbook inventory and version checks together. Only published versions belong in the API registry fallback.

For a **future Laravel release**, validate the Composer manifest and run `php sdk/sdk-laravel-php/tests/check.php`. Keep the Composer version unset. Compare the tested `git subtree split --prefix=sdk/sdk-laravel-php HEAD` commit with the public Laravel mirror main branch before tagging. After confirming a new unpublished version, use the Bash and zsh safe refspec `"${laravel_sha}:refs/tags/${laravel_tag}"` to push only the new tag to the standalone repository. Verify Packagist indexing before upgrading workers.

For a **future .NET release**, increment the version in `ErrTap.csproj`, run `dotnet run --project sdk/sdk-dotnet-tests/ErrTap.TransportTests.csproj` and inspect `dotnet pack sdk/sdk-dotnet/ErrTap.csproj -c Release`. A new `dotnet-v<version>` tag on the tested monorepo commit triggers `publish-nuget.yml` with trusted publishing. Verify NuGet indexing before upgrading consumers.

## Maintaining source sync

Run **Sync SDK mirrors** on main to repeat the source sync. The two jobs independently split the Git history, fast-forward only the target main branch and compare commit IDs. They never push release tags. A non-fast-forward rejection requires reviewing changes made directly to the public repository.

| Destination | Repository secret in ErrTap/observer-app |
| --- | --- |
| ErrTap/errtap-sdks | `SDKS_MIRROR_DEPLOY_KEY` |
| ErrTap/errtap-laravel | `LARAVEL_MIRROR_DEPLOY_KEY` |

To rotate credentials, create a separate Ed25519 pair per destination. Register each public key as a write-enabled [deploy key](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys) on its destination. Store the corresponding private key, including line breaks, in the named Actions secret on the source repository. Verify the new workflow before retiring the replaced key. If GitHub changes its host key, confirm the replacement against [GitHub's published fingerprints](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints) before updating the pin.
