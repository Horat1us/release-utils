# Release changes

`release-changes` reads local Git history and prints one line of JSON for `RELEASE_CHANGES`.
It makes no GitHub requests.

```json
{"from":"v1.0.0","fromSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","toSha":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","total":1,"truncated":false,"commits":[{"sha":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","type":"feat","scope":"api","description":"list releases","refs":["#61"]}]}
```

`from` names the excluded start. `fromSha` and `toSha` are the full commit IDs for comparison.
`commits` runs newest first along the first parent. A merge contributes its own subject.
Each entry has a `sha` and the [parsed subject](commit-format.md#parser).
A `BREAKING CHANGE:` or `BREAKING-CHANGE:` footer also sets `breaking: true` and
supplies up to 300 characters of `breakingNote`. Absent fields are omitted.

`total` counts commits after skipping version-only subjects such as `7.2.0`,
`v7.2.0`, `26.09.1` and `Release 7.2.0`. A bump alone gives a valid empty range
(`total: 0`). Above 200 commits or 32 KB of JSON the oldest entries drop out
whole and `truncated` becomes `true`. The full count stays in `total`.

## History and range

Use `fetch-depth: 0` on `actions/checkout` for tags and history. CodeBuild needs
a full clone. Choose **Full clone** for the CodePipeline source output because the
default ZIP has no `.git` directory.

```sh
release-changes --match='v*' --exclude='*-ios'
release-changes --match='stable-*' --match='beta-*' --exclude='*-ios' --exclude='*-web'
release-changes --since=v1.0.0 --commit="$GITHUB_REF_NAME"
```

The first two commands start at the nearest earlier matching tag on the first-parent
line, lightweight or annotated. Both filters accept repeated Git globs. Use one
channel pattern such as `--match='stable-*'` to stay within that channel.
`--since` selects an explicit ancestor instead. The end defaults to `HEAD`.
Pass the tagged ref to `--commit` when the workflow reports a different commit.

Missing Git, a shallow checkout, no matching tag or an unrelated start produces
a warning on stderr, no stdout and exit status 0. The notice uses the single commit.

```text
release-changes: history unavailable: shallow checkout
```

## Passing the value on

In one shell, quote the value. For later steps in the same GitHub job, write it to `GITHUB_ENV`.

```sh
export RELEASE_CHANGES="$(release-changes --match='v*')"
echo "RELEASE_CHANGES=$(release-changes --match='v*')" >> "$GITHUB_ENV"
```

For another job, expose a step output as a job output. Commit subjects are untrusted.
Pass the output through `env` and never interpolate it into `run`.

```yaml
jobs:
  build:
    runs-on: ubuntu-latest
    outputs:
      changes: ${{ steps.notes.outputs.changes }}
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - id: notes
        run: |
          npm i -g --ignore-scripts @horat1us/release-utils@7.2.0
          echo "changes=$(release-changes --match='v*')" >> "$GITHUB_OUTPUT"
  notify:
    needs: build
    runs-on: ubuntu-latest
    env:
      RELEASE_CHANGES: ${{ needs.build.outputs.changes }}
    steps:
      - uses: actions/checkout@v7
      - run: npx --yes -p @horat1us/release-utils@7.2.0 telegram-notify-deploy --release-type=package --environment=production
```

In CodeBuild, run the quoted `export` in a build command, then
`codebuild-export-git-env > env.json`. `telegram-notify-deploy` reads that file.
Pass it as an artifact for a separate notify project. For the CodePipeline Lambda
handler, list both variables in `buildspec.yml`. CodeBuild exports their final values.

```yaml
env:
  exported-variables:
    - META_VERSION
    - RELEASE_CHANGES
```

For `sendDeployNotice`, set `deployment.changes` to `JSON.parse(process.env.RELEASE_CHANGES)`
when the value is present.

The 32 KB limit fits a Linux environment variable (128 KB per value), GitHub job
outputs (1 MB per job) and CodePipeline action outputs (122,880 bytes shared with
`META_VERSION` and all other output variables of that action).

## GitHub Release notes

`--format=json` is the default. Unknown formats exit with status 1. Use `release-changes --match='v*' --format=markdown`
to print GitHub Release notes for the same range.

```markdown
6 features since v7.1.0

## ✨ Features
- **notify:** Send Telegram alarm state notices (#140)
- **notify:** Handle CloudWatch alarm state changes in Lambda (#141)
- **notify:** Route Telegram notices by custom tag (#142)
- **notify:** Reply to the alarm notice on CloudWatch recovery (#149)
- **notify:** Announce releases waiting for action (#152)
- **notify:** Send waiting notices for manual CodePipeline approvals (#153)

**All changes:** https://github.com/example-org/example-api/compare/<fromSha>...<toSha>
```

The [notice sections](telegram-notify.md#release-changes) keep their order.
Markdown lists every retained change, including an **Internal** section at the end.
Each bullet keeps its scope in bold and references in parentheses. A breaking footer
appears as an indented quote inside its bullet. The comparison needs both
`GITHUB_SERVER_URL` and `GITHUB_REPOSITORY`. An empty range prints
`No changes since v7.1.0.` and a truncated one shows the full count, for example
`210 changes since v7.1.0`.

In a tag workflow, give the release job `contents: write` separately from the
publish job that has `id-token: write`. The command prints Markdown and `gh`
creates the release. `${GITHUB_REF_NAME#v}` drops a leading `v` from the title.

```yaml
release:
  needs: publish
  runs-on: ubuntu-latest
  permissions:
    contents: write
  steps:
    - uses: actions/checkout@v7
      with:
        fetch-depth: 0
    - env:
        GH_TOKEN: ${{ github.token }}
      run: |
        npm i -g --ignore-scripts @horat1us/release-utils@7.2.0
        release-changes --match='v*' --format=markdown > notes.md
        gh release create "$GITHUB_REF_NAME" --title "${GITHUB_REF_NAME#v}" --notes-file notes.md
```

For an existing release, set `tag` to its tag and regenerate the notes before editing it.

```sh
release-changes --commit="$tag" --match='v*' --format=markdown > notes.md
gh release edit "$tag" --notes-file notes.md
```
