---
name: release
description: Publish a new Αγρολόγιο version to installed Windows apps
argument-hint: "[version]"
disable-model-invocation: true
---
Release Αγρολόγιο version $ARGUMENTS.

1. Start from an up-to-date `main` and make a branch.
2. Run `npm version $ARGUMENTS --no-git-tag-version`.
3. Run `npm ci`, then `node .claude/hooks/check-page.js --all`. Stop if anything fails.
4. Update `README.md` if this version changes what it describes.
5. Commit, push the branch and open a pull request. Ask me before merging.
6. After the merge, fetch and confirm that `origin/main` has version `$ARGUMENTS` in `package.json`.
7. The `release` workflow publishes to installed apps, so ask me before starting it.
   Start it on `main`. If you cannot from here, ask me to press Run workflow in
   GitHub → Actions → release.
8. Follow the run and tell me whether release `v$ARGUMENTS` was published.
