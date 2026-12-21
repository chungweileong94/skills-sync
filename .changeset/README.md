# Releases

Run `pnpm changeset` for a user-facing change. Choose patch, minor, or major, write a short release note, and commit the generated Markdown file with your change.

On pushes to `main`, the Release workflow collects pending changesets into a **Version Packages** pull request. Review the version and `CHANGELOG.md` before merging. Merging publishes the package to npm and creates a GitHub release. To retry a failed publish, run **Release** manually on `main`.

The workflow uses npm trusted publishing. In the package settings on npm, add a GitHub Actions publisher for `chungweileong94/skills-sync` with workflow filename `release.yml`. Leave the environment blank and allow direct publishing. GitHub Actions needs permission to create pull requests in this repository.
