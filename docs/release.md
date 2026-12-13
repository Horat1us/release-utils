# Release (`release`)

Bumps a project's semantic version in `meta.json`, `package.json`, or the latest git tag, optionally commits tracked changes, and creates a matching git tag.

## Usage

```bash
release <type> [message...]

# Direct script path
./release.js <type> [message...]
```

**Requirements:** `node`, `git`.

> **Node.js & OS compatibility note:** `release.js` uses legacy multi-flag shebang options (`#!/usr/bin/env node --no-warnings --experimental-modules --es-module-specifier-resolution=node`) and extensionless ESM imports (`./utils/file`, `./utils/git`, `./utils/version`, `./version`). On Linux, multi-argument `#!` lines fail before Node.js starts on any Node.js version, and `--es-module-specifier-resolution` is not supported in Node.js `>= 18` (`ERR_MODULE_NOT_FOUND` for `./utils/file`).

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
- **File update mode:** Rewrites the version file with 2-space JSON indentation, stages and commits all tracked changes via `git commit -am '<msg>'`, and creates git tag `<version>`.
  - Default commit message: `Release <version>`
  - With `[message...]`: `[<version>] <message>` (passed unescaped inside single quotes, so avoid `'` in messages).
- **Git tag fallback mode:** When no valid version file is updated, reads the latest tag via `git describe --tags $(git rev-list --tags --max-count=1)`, increments it, and creates git tag `<version>` without creating a commit.
- **Local only:** Does not push commits or tags to any remote.

## Exit Codes

Node.js maps negative `process.exit()` codes modulo 256 on POSIX systems.

| Code (POSIX) | Source | Reason |
|---|---|---|
| `0` | Normal exit | Release version updated and git tag created. |
| `1` | Uncaught error | Unhandled runtime error (e.g., `git commit -am` has nothing to commit, git tag already exists, malformed JSON in `meta.json` / `package.json`, or module load failure). |
| `-1` (`255`) | `process.exit(-1)` | Missing or invalid `<type>` (must be `major`, `minor`, or `patch`). |
| `-2` (`254`) | `process.exit(-2)` | Git command failed when reading the latest tag (e.g., no tags exist or not a git repository). |
| `-3` (`253`) | `process.exit(-3)` | No valid version file found and the latest git tag does not match `X.Y.Z`. |

## Examples

```bash
# Bump patch version (e.g. 1.2.3 -> 1.2.4), commit "Release 1.2.4" (if file updated), tag 1.2.4
release patch

# Bump minor version with a custom commit message "[1.3.0] Add dark mode"
release minor Add dark mode

# Bump major version (e.g. 1.3.0 -> 2.0.0) and tag 2.0.0
release major
```
