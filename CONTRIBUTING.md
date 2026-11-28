# Contributing to CazzTools

Bug reports, documentation fixes, and code changes are welcome. Use the [issue forms](https://github.com/YangCazz/CazzTools/issues/new/choose) for public reports and the [security policy](SECURITY.md) for vulnerabilities. Follow the [code of conduct](CODE_OF_CONDUCT.md) in project spaces.

## Develop locally

Use Node.js 22 or later. From the repository root, run the same checks used for changes to the plugin.

```sh
npm ci
npm test
```

`npm test` builds the plugin before running checks. Run `npm run build` for a standalone build.

- `ui/` contains the quota panel, styles, and host-side behavior.
- `src/` exposes the MCP tools and reads quota data from the local Codex App Server.
- `scripts/build.mjs` bundles the interface and server into `plugins/codex-quota/dist/`.

For desktop verification, follow the [source install steps](README.en.md#install-from-source) with your local checkout. Rebuild and reinstall to test changes from that checkout. Verify the main sidebar and the conversation sidebar when a change affects the panel. Use synthetic usage data for tests and screenshots shared publicly.

## Open a pull request

Describe the user-visible change and how you verified it. Link the relevant issue if one exists. For interface changes, an example screenshot or a short description helps reviewers reproduce the result. Update the English and Chinese READMEs when an installation command or user-visible workflow changes.

## Prepare a release

- Synchronize the version in `package.json`, `package-lock.json`, the plugin manifest, the MCP server in `src/server.mjs`, and the panel client in `ui/panel.mjs`.
- Run `npm ci` and `npm test` to verify the build and tests. Verify both sidebar entry points from the rebuilt plugin.
- Move the completed changes from Unreleased to the new version in [CHANGELOG.md](CHANGELOG.md).
- Tag the verified commit as `vX.Y.Z` and prepare a GitHub Release draft from that tag with notes from the changelog. Publish the draft when release timing is agreed.
