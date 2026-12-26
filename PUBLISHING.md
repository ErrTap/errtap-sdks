# ErrTap SDK release runbook

## Verified releases on 26 December 2026

| Package | Previous | Published | Changes |
|---|---|---|---|
| errtap/laravel | 0.4.2 | 0.4.3 | Shared cooldown coordination, quota rechecks and diagnostics |
| @errtap/browser | 0.6.1 | 0.6.2 | One-hour quota recheck, offline queue survives short outages, repeats keep their feedback link, no tracing loop |
| @errtap/node | 0.5.1 | 0.5.2 | One-hour quota recheck, offline queue survives short outages, crashes bypass the queue, no tracing loop |
| @errtap/nestjs | 0.5.1 | 0.5.2 | Requires Node SDK ^0.5.2 |
| @errtap/next | 0.6.1 | 0.6.2 | Requires browser ^0.6.2 and Node SDK ^0.5.2 |
| @errtap/react-native | 0.5.3 | 0.5.4 | One-hour quota recheck, offline queue survives short outages, quota replies do not use up a stored crash's attempts |
| ErrTap (.NET) | 0.3.0 | 0.3.1 | One-hour quota recheck and continued delivery when `GetContext` throws |

## 1. Verify and publish

This release is complete. Run `bash scripts/publish-sdk-patches.sh --verify` to check it again. For a new release, update the targets and reviewed artifact hashes before publishing. Run only one publisher at a time. npm may accept an upload before its version appears in the registry.

Use a clean, full checkout of the tested monorepo commit after CI and the source mirrors pass. You need Node 24.9+, PHP, Composer, .NET 8, GitHub push access and the npm publisher account. The NuGet workflow uses the repository's existing trusted publishing policy. The app deployment and mirror sync publish no packages.

```bash
npm ci
bash scripts/publish-sdk-patches.sh --check
npm whoami --registry=https://registry.npmjs.org/ || npm login --registry=https://registry.npmjs.org/
bash scripts/publish-sdk-patches.sh --publish
bash scripts/publish-sdk-patches.sh --verify
```

Only `--publish` writes to remotes. The script checks the full train before the first release. It pushes the Laravel tag to the standalone repository, verifies the Packagist commit, then publishes browser, Node, NestJS, Next.js and React Native in order. Every npm archive is packed, checked and compared against registry integrity before advancing. Finally the monorepo tag `dotnet-v0.3.1` starts the NuGet workflow and the script waits for indexing.

If approval, indexing or authentication interrupts the run, inspect the registry and GitHub Actions. Finish any requested npm approval. Rerun from the same checkout. Existing releases with matching contents are skipped. Never move a published tag. If the NuGet tag exists and the workflow failed, repair the failure and rerun the original workflow on the release tag. Inspect package contents on a mismatch and use a new reviewed version for corrections.

## 2. Check consumers

Install the exact versions above in a disposable or staging consumer. Save its previous lockfile. Keep synthetic events out of production.

1. Check SDK identity, release and environment on an error and log in the intended project. Confirm both records in the dashboard after worker processing.
2. Run two simultaneous server requests through `withRequest` or `requestMiddleware`. Await each capture, then verify feedback attaches only within that request. Outside a scope, supply an explicit event ID if linking is required. Verify feedback URLs exclude query and fragment data.
3. Enable `bufferOffline` and `deliveryStats` on a test client. Simulate a short 429 with a local transport stub. Call `flush()` after the delay, check the original keys and inspect `getDeliveryStats()`. Counters are local and do not use quota. Check React Native storage on a second launch.
4. If a regression appears, pause further publication and pin the previous versions and lockfile. Roll back the wrappers and base SDKs together, rebuild and redeploy consumers. Release corrections under fresh versions.

## 3. Update the dashboard and guides after publication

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
