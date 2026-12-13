# Release (`release`)

Bumps a project's semantic version in `meta.json`, `package.json`, or the latest git tag, optionally commits tracked changes, and creates a matching git tag.

## Usage

```bash
release <type> [message...]

# Direct script path
./release.mjs <type> [message...]
```

**Requirements:** Node.js 22 or later, `git`.

## Arguments

| Argument | Required | Description |
|---|---|---|
| `<type>` | Yes | Version component to increment: `major`, `minor`, or `patch`. Resets lower-order components to `0`. |
| `[message...]` | No | Optional commit message words (joined with spaces and trimmed). Used only when a version file is updated; ignored in git-tag-only mode. |

## Behavior & Notes

- **Version format:** Strictly `X.Y.Z` (`^\d+\.\d+\.\d+$`) — no `v` prefix or prerelease/build suffix.
- **File lookup order:**
  1. Checks `./meta.json` in the current working directory.
  2. Only if `./meta.json` does not exist, checks `./package.json`.
  3. If the found file does not contain a valid `X.Y.Z` string in `version`, logs `skip <file>` to stderr and falls back to git tags without checking `./package.json`.
- **File update mode:** Rewrites the version file with 2-space JSON indentation and a trailing newline, stages and commits all tracked changes via `git commit -am <msg>`, and creates git tag `<version>`.
  - Default commit message: `Release <version>`
  - With `[message...]`: `[<version>] <message>`. Git runs without a shell, so quotes, `$VAR` and `$(...)` stay literal.
- **Git tag fallback mode:** When no valid version file is updated, reads the latest tag (`git rev-list --tags --max-count=1`, then `git describe --tags <rev>`), increments it, and creates git tag `<version>` without creating a commit.
- **Local only:** Does not push commits or tags to any remote.

## Exit Codes

| Code | Reason |
|---|---|
| `0` | Release version updated and git tag created. |
| `1` | Missing or invalid `<type>` (must be `major`, `minor`, or `patch`), or an unhandled runtime error (e.g., `git commit -am` has nothing to commit, git tag already exists, malformed JSON in `meta.json` / `package.json`). |
| `2` | Git command failed when reading the latest tag (e.g., not a git repository). |
| `3` | No valid version file found, and the repository has no tags or the latest tag does not match `X.Y.Z`. |

## Examples

```bash
# Bump patch version (e.g. 1.2.3 -> 1.2.4), commit "Release 1.2.4" (if file updated), tag 1.2.4
release patch

# Bump minor version with a custom commit message "[1.3.0] Add dark mode"
release minor Add dark mode

# Bump major version (e.g. 1.3.0 -> 2.0.0) and tag 2.0.0
release major
```
