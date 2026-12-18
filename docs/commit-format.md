# Commit format

`commit-format` checks the pull request title that becomes the squash commit subject.

```text
<type>[(<scope>)][!]: <description>
```

Use a lowercase type, an optional scope (lowercase letters, digits, `-`, `.` or `/`),
a colon and a space, then a nonempty description.

| Type | Meaning | Release notes |
|---|---|---|
| `feat` | New behavior | Features |
| `fix` | Corrected behavior | Fixes |
| `perf` | Faster operation | Improvements |
| `revert` | Undo a change, including GitHub's `Revert "…"` | Other changes |
| `refactor` | Restructure code | Internal count |
| `docs` | Documentation | Internal count |
| `test` | Tests | Internal count |
| `build` | Build system or dependencies | Internal count |
| `ci` | Automation | Internal count |
| `chore` | Maintenance | Internal count |
| `style` | Formatting | Internal count |

Use `feat` or `fix` for behavior readers will notice. Calling it `chore` hides it in the internal count.

- Accepted titles include `feat: list releases`, `fix(aws/ecs): report failures` and `feat(api)!: drop v1`.
- `Feat: list releases` and `fix(API): report failures` use capitals. `update: x` has an unknown type. `fix:` lacks a description. All fail.

## Breaking changes and references

A `!` before the colon or a `BREAKING CHANGE:` footer moves any type to Breaking changes.
The footer text appears under the release note bullet. With squash merges, put the footer
in a commit in the pull request so the commit details carry it through.

```text
feat(api)!: drop v1

BREAKING CHANGE: Send requests to v2.
```

A ticket may lead the subject as `[ABC-12]`. Ticket keys and pull request numbers may
follow it as `(ABC-12) (#61)`. GitHub appends the pull request number on merge.
The parser keeps these references in order and removes them from the description.

## Adoption

Save this workflow in `.github/workflows/commit-format.yml`. It needs no checkout or token.
Pass the title through the environment so the shell never interprets it.

```yaml
name: Commit format
on:
  pull_request:
    types: [opened, edited, synchronize, reopened]
permissions: {}
jobs:
  commit-format:
    runs-on: ubuntu-latest
    steps:
      - env:
          PR_TITLE: ${{ github.event.pull_request.title }}
        run: npx --yes -p @horat1us/release-utils@7.2.0 commit-format
```

Append `--types=feat,fix` to allow only those types. To check locally, run
`PR_TITLE='feat: x' npx -p @horat1us/release-utils@7 commit-format`.

## Repository settings

In **Settings → General → Pull Requests**, allow only squash merging so each pull
request contributes one subject. Set **Default commit message** to **Pull request title and commit details**.
Otherwise a single-commit pull request can land with an unchecked commit subject.
The equivalent [repository settings](https://docs.github.com/en/rest/repos/repos#update-a-repository) are

```sh
gh api -X PATCH repos/example-org/example-api \
  -F allow_squash_merge=true -F allow_merge_commit=false -F allow_rebase_merge=false \
  -f squash_merge_commit_title=PR_TITLE -f squash_merge_commit_message=COMMIT_MESSAGES
```

Separately, in **Settings → Rules → Rulesets**, edit the active branch ruleset for
`master`. Require a pull request, select only **Squash** under allowed merge methods
and require the `commit-format` status check after it has run. This enforces the merge
method on the branch and blocks titles that fail the check.

Existing history stays intact. Older untyped commits appear under Other changes until the next release tag.

## Parser

```js
import { parseSubject } from "@horat1us/release-utils/changes";

parseSubject("feat(api)!: drop v1 (#61)")
// { type: "feat", scope: "api", breaking: true, description: "drop v1", refs: ["#61"] }
parseSubject("[ABC-12] Sitemap updated")
// { description: "Sitemap updated", refs: ["ABC-12"] }
```

Only `description` is always present. An unrecognized subject has no `type`.
The parser reads the subject alone. The range collector reads breaking footers.
