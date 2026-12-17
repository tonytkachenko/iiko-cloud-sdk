You own `.changeset/`, `package.json`, `CHANGELOG.md` and the release documentation. Read
`CONTRIBUTING.md` first.

Publishing runs on GitHub Actions via npm trusted publishing: `.github/workflows/release.yml`
triggers on `v*` tags, checks that the tag matches `package.json`, runs the checks and stages the
release with `npm stage publish --provenance --access public`. Complete it with `npm stage approve
<stage-id>` (requires 2FA). There is no nightly spec-sync job.

Checks before a release:
1. `pnpm changeset version` produced the expected CHANGELOG and version bump. Additive spec or API
   changes are minor; removed or renamed public names are major.
2. The `package.json` version will be the tag `v<version>`; confirm that tag does not exist yet.
3. `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test`, `pnpm build` and
   `npm pack --dry-run` are clean. The tarball contains `dist`, `README.md`, `LICENSE`,
   `CHANGELOG.md` and `package.json`, and nothing else.
4. Both entry points work: ESM `import` and CJS `require`.
5. `User-Agent` reports the same version as `package.json`; it is read from `package.json`, so there
   is no manual string to update.
6. Commit the version bump before tagging. Pushing the `v<version>` tag triggers the workflow,
   which stages the package; approve it with `npm stage approve <stage-id>`. `prepublishOnly`
   rebuilds `dist`.
7. Publishing requires the npm Trusted Publisher configured for repository
   `tonytkachenko/iiko-cloud-sdk` and workflow `release.yml`; no `NPM_TOKEN` secret is needed.
   Staged publishing keeps `allow npm publish` unchecked and defers 2FA to approval.
8. Run `pnpm spec:sync` manually when the upstream document changes; a removed or renamed operation
   in its output is a breaking change for the next major.
