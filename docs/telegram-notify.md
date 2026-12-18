# Telegram Deploy Notifications (`telegram-notify-deploy`)

Sends HTML-formatted deployment status notifications to a Telegram chat from AWS CodeBuild or GitHub Actions (or any CI with git environment variables).

## Usage

```bash
telegram-notify-deploy [--release-type=<type>] [--environment=<env>] [--tags=<tag,...>] [--organization=<name>] [--project=<name>] [--url=<url>] [--url-style=link|button] [--actor=<name>] [--status=<status>] [--step=<text>] [--note=<text>] [--commit=<ref>] [--thread-id=<id>] [--silent[=<mode>]] [--dry-run]

# Direct script path
./notify/index.mjs [--release-type=<type>] [--environment=<env>] [--tags=<tag,...>] [--organization=<name>] [--project=<name>] [--url=<url>] [--url-style=link|button] [--actor=<name>] [--status=<status>] [--step=<text>] [--note=<text>] [--commit=<ref>] [--thread-id=<id>] [--silent[=<mode>]] [--dry-run]
```

**Requirements:** Node.js 22 or later.

## API

`sendDeployNotice` sends one notice from explicit values, for code that runs outside a build. It reads no `process.env` and no files, and has no GitHub token or commit lookup: the caller passes the commit data. It validates, renders, routes to topics, applies the silent mode, retries and redacts the bot key exactly as the command does.

```js
import { sendDeployNotice } from "@horat1us/release-utils/notify";

await sendDeployNotice({
    status: "failed",              // success | failed | cancelled | superseded | waiting (required)
    organization: "example-org",
    project: "example-api",
    environment: "test",           // dev | test | staging | production
    releaseType: "backend",        // android | ios | web | backend | internal | telegram | package
    version: "2026.12.16",         // else tag, branch or the short commit hash
    branch: "main",
    commit: { sha: "a1b2c3d", url: "https://github.com/example-org/example-api/commit/a1b2c3d", message: "fix: guard callback", author: "developer" },
    previousCommit: "1111111",     // with repositoryUrl, for the Diff link
    repositoryUrl: "https://github.com/example-org/example-api",
    actor: "maintainer",
    tags: ["hotfix"],
    releaseUrl: { url: "https://example.com", style: "link" },   // style: link (default) | button
    run: { provider: "AWS", label: "CodePipeline", url: "https://console.aws.amazon.com/…", durationMs: 302000 },
    step: "Build / Build",         // shown for failed and waiting
    note: "Check the build log.",
}, {
    telegram: { botApiKey, chatId, threadId, threadMap: { "type.backend": 12, default: 3 }, silent: "non-prod" },
    dryRun: false,
});
```

Optional `deployment.changes` takes the parsed object
`{ from, fromSha, toSha, total, truncated, commits }` described in [Release changes](release-changes.md).
An invalid range warns and falls back to the single commit.

Only `status` is required. `telegram.botApiKey` and `telegram.chatId` are required unless `dryRun` is set. `threadId`, `threadMap` and `silent` follow [Forum topics](#forum-topics) and [Silent notifications](#silent-notifications); `tag` is the ref in the header when there is no `version`. `run` is the first item of the CI line (`AWS CodePipeline (5m 2s)`, linked), and `failedStep` is an alias for `step` (see [Message format](#message-format)). Other bad values reject with a plain `Error` before anything is sent.

The promise resolves with the Telegram message, or with `{ dryRun: true, payload }` under `dryRun`, which also prints the payload like the flag does. When Telegram stays unreachable after the retries, it rejects with an error whose `transient` is `true`, so the caller decides whether that matters; the command exits `0` on the same failure.

### Alarm notices

Pass explicit values, including the same Telegram options or dry run flag as a deployment.

~~~js
import { sendAlarmNotice } from "@horat1us/release-utils/notify";

await sendAlarmNotice({
    name: "High latency", state: "alarm", previousState: "ok",
    organization: "example", project: "example-api", environment: "production",
    region: "us-west-2", tags: ["latency"], alarmUrl: { url, style: "button" },
}, { telegram: { botApiKey, chatId } });
~~~

Only a nonblank name and state are required. Both state fields accept 🔴 `alarm`,
🟢 `ok` and ⚪ `insufficient_data`. An OK after an alarm gets `#resolved`, other OKs get `#ok`.
Use an HTTP(S) URL with style `link` (default) or `button`. Alarms follow failure sound settings,
other states follow success settings. Without an explicit thread ID the environment and default
topics are shared with deployments. Release type keys apply only to deployments.

To reply to a prior message, pass `replyTo` next to `telegram` in the second argument.

~~~js
await sendAlarmNotice({ name: "High latency", state: "ok", previousState: "alarm" }, {
    telegram: { botApiKey, chatId, threadId: 42 },
    replyTo: [{ chatId, threadId: 42, messageId: 5678 }],
});
~~~

The first entry matching the configured chat and resolved topic as strings wins. Omit
`threadId` for a message outside a topic. With no match the notice is sent normally.
[Telegram reply parameters](https://core.telegram.org/bots/api#replyparameters) allow
delivery even if the original message has been deleted.

### Deployment sources

To notify from the outcome of an AWS CodePipeline execution, use the Lambda handler [`@horat1us/release-utils/notify/aws-codepipeline`](aws-codepipeline-notify.md), which builds the deployment from the execution and calls this API.

## Modes

The script automatically selects one of two modes based on environment variables:

| Mode | Trigger | Data Sources |
| --- | --- | --- |
| **GitHub / env-vars** | `GITHUB_REPOSITORY` is non-empty, and either `GITHUB_ACTIONS` is `true` or all of `GIT_COMMIT_MESSAGE`, `GIT_COMMIT_AUTHOR` and `GIT_COMMIT_URL` are non-empty | Environment variables; in GitHub Actions also the local git checkout (see [Commit details in GitHub Actions](#commit-details-in-github-actions)) |
| **AWS CodeBuild / `env.json`** (default fallback) | Any other case | `./env.json` (generated by [codebuild-export-git-env](codebuild-export-git-env.md)) and optional `./meta.json` |

In **AWS CodeBuild** mode:
- `./env.json` (resolved relative to the current working directory) is required and supplies `CODEBUILD_BUILD_SUCCEEDING` (`"1"` = success, otherwise failure, unless a [status](#release-status) is given), `CODEBUILD_PROJECT` (prefix before `:`), `CODEBUILD_RESOLVED_SOURCE_VERSION`, `CODEBUILD_GIT_SHORT_COMMIT`, `CODEBUILD_GIT_COMMIT`, `CODEBUILD_GIT_MESSAGE`, `CODEBUILD_GIT_AUTHOR`, `CODEBUILD_BUILD_NUMBER`, `CODEBUILD_BUILD_URL`, `CODEBUILD_GIT_BRANCH`, `CODEBUILD_GIT_TAG`, `CODEBUILD_START_TIME`, `CODEBUILD_WEBHOOK_PREV_COMMIT`, and optionally `RELEASE_TYPE` / `RELEASE_ENVIRONMENT` / `RELEASE_TAGS` / `RELEASE_ORGANIZATION` / `RELEASE_PROJECT` / `RELEASE_URL` / `RELEASE_URL_STYLE` / `RELEASE_ACTOR` / `RELEASE_STATUS` / `RELEASE_STEP` / `RELEASE_NOTE` / `RELEASE_CHANGES` / `META_VERSION`.
- The version on the first line is, in order: `META_VERSION` from `env.json` when non-empty; the `version` of the optional `./meta.json` when it is a non-empty string; the git tag (`CODEBUILD_GIT_TAG`). A `meta.json` that is missing, is not valid JSON or has no string `version` is ignored.

## Message Format

```text
✅ example-api 2026.12.15

> fix(payment): handle duplicate payment callbacks
>
> Prevent processing the same transaction twice.
> Add regression coverage for repeated callbacks.

master · a1b2c3d · 👤 #developer · ▶️ #maintainer

#example_org · #example_api
#success · #backend · #production

AWS CodeBuild #2847 (2m 14s) · Diff · Open ↗
```

GitHub splits `GITHUB_REPOSITORY` into owner and repository. CodeBuild uses `REPO_OWNER` and `REPO_NAME` independently. If the name is missing, it uses the part of `CODEBUILD_PROJECT` before `:`. An unknown organization has no hashtag. For a stable display across builds, use `--organization=Example-Org --project=example-api` or set `RELEASE_ORGANIZATION` and `RELEASE_PROJECT`. These only affect presentation. Links keep the original repository. The [CodePipeline handler](aws-codepipeline-notify.md#where-the-notice-comes-from) reads the project from the `ReleaseProject` pipeline tag instead, or from the tag named by its `RELEASE_PROJECT_TAG` setting. Without `RELEASE_ORGANIZATION`, it reads the organization from the `ReleaseOrganization` tag, or from the tag named by its `RELEASE_ORGANIZATION_TAG` setting.

Blank lines separate the following sections. Empty sections are omitted. Forum routing does not affect the text. A failed notice that knows the failed step has one more section right after the header, `Failed at <b>Deploy</b>` (the other statuses never show it):

```text
🛑 example-api 2026.12.15

Failed at Deploy
```

1. The status emoji (see [Release status](#release-status)) is followed immediately by 🛠️ for dev, 🧪 for test or 🔬 for staging. Production and an unset environment have no marker. The bold project keeps its spelling and punctuation. Mobile releases add ` · Android` or ` · iOS`. The version in `<code>` comes from CodeBuild as described above or the GitHub tag (`GITHUB_REF_TYPE=tag`). Without a version the header uses the branch, then the short hash.
2. One `<blockquote expandable>` contains the complete commit message, including a single-line subject. Internal blank lines and indentation are preserved.
3. The branch in `<code>` (`CODEBUILD_GIT_BRANCH` unless it is `HEAD`, or `GITHUB_REF_NAME` unless the ref is a tag; for a pull request GitHub gives `<number>/merge`), the short commit hash, linked to the commit (plain text: the Bot API does not allow `<code>` inside a link), `👤 #author`, and `▶️ #actor`, who started the release (see `--actor`), unless it is the same hashtag as the author. The hash and its link appear only when both the hash and the commit URL are known. AWS CodeBuild builds the URL `https://github.com/<REPO_OWNER>/<REPO_NAME>/commit/<sha>` itself (see [Commit and Repository](#aws-codebuild-mode--commit-and-repository)). The hash is the first 7 characters of the `/commit/<sha>` part of the commit URL, so the hash and the link name the same commit; without one, of `CODEBUILD_GIT_SHORT_COMMIT`, `CODEBUILD_RESOLVED_SOURCE_VERSION` or `CODEBUILD_GIT_COMMIT` (AWS CodeBuild) or `GITHUB_SHA` (GitHub; see `--commit`).
4. Organization and project hashtags share one line. The next contains the status hashtag (such as `#success`), release type, environment and custom tags, in order. Only the first occurrence of each normalized hashtag is kept across both lines.
5. The CI line, items joined by ` · `:
   - The CI run, always first: `[provider ]<link>[ (duration)]`, where the link is `<label>[ #<number>]` to the run URL, and nothing when there is no URL. AWS CodeBuild: `AWS CodeBuild #<CODEBUILD_BUILD_NUMBER>` (shown when both the number and `CODEBUILD_BUILD_URL` are set), with the time from `CODEBUILD_START_TIME` to when the notifier runs (`42s`, `2m 14s`, `1h 5m`); a start time that is not a number, in the future or 24 h or more ago is ignored.
   - GitHub: a `GitHub Actions #<GITHUB_RUN_NUMBER>` link (no number when `GITHUB_RUN_NUMBER` is unset) to `<GITHUB_SERVER_URL>/<GITHUB_REPOSITORY>/actions/runs/<GITHUB_RUN_ID>`, when `GITHUB_RUN_ID` is set.
   - `Diff`, a GitHub compare link from the previous to the current commit, when the previous commit is known, is not all zeros and differs from the current one. AWS CodeBuild: `CODEBUILD_WEBHOOK_PREV_COMMIT` (webhook-triggered builds only) to `CODEBUILD_RESOLVED_SOURCE_VERSION` or `CODEBUILD_GIT_COMMIT`, in `https://github.com/<REPO_OWNER>/<REPO_NAME>`. GitHub: `GITHUB_EVENT_BEFORE` to `GITHUB_SHA` (or the `--commit` one).
   - `Open ↗`, a link to the release URL, in the `link` style (see [Release URL](#release-url)).

**Hashtags:** the value is lowercased, a leading `#` is dropped, every run of characters other than Unicode letters, digits and `_` becomes one `_`, and leading/trailing `_` are trimmed (`example-org` → `#example_org`, `Jane Doe` → `#jane_doe`). Empty and all-digit hashtags are omitted. Authors and actors without a valid hashtag appear as plain text.

## Release changes

[Collect and pass the range](release-changes.md) as `RELEASE_CHANGES`. The command
reads it from `env.json` in CodeBuild, then from the environment. Without a value
the single commit and Diff stay unchanged. Invalid JSON or a malformed range adds
a warning and uses the same fallback.

```text
✅ example-api v7.2.0

6 features · since v7.1.0
┃ ✨ Features
┃ • Send Telegram alarm state notices
┃ • Handle CloudWatch alarm state changes in Lambda
┃ • Route Telegram notices by custom tag
┃ • Reply to the alarm notice on CloudWatch recovery
┃ • Announce releases waiting for action
┃   +1 more feature

bed02fb · 👤 #example_user

#example_org · #example_api
#success · #package · #production

GitHub Actions #42 · All changes
```

Each change appears once. Breaking changes take precedence.

| Section | Commits |
|---|---|
| ⚠️ Breaking changes | Any with `breaking: true` |
| ✨ Features | `feat` |
| 🐛 Fixes | `fix` |
| ⚡ Improvements | `perf` |
| Other changes (Changes when alone) | `revert`, unknown or missing type |
| Internal count only | `chore`, `ci`, `test`, `build`, `docs`, `refactor`, `style` |

The summary stays visible above one expandable quote. Each section shows up to
five descriptions, oldest first, then a count of the rest. Scope, references and
breaking notes stay out of the quote. The quote shrinks to fit the 4096-character
message limit. **All changes** replaces **Diff** and compares the two full SHAs
when a repository URL is available. A truncated range shows the retained count
(`200+ changes since v7.1.0`). An empty range shows `No changes since v7.1.0`
without a quote.

## CLI Flags

Use `=` between a flag and its value. The CLI ignores space-separated values, so `--thread-id 11` leaves the flag without a value and fails validation. Use `--thread-id=11`. Only `--silent` and `--dry-run` may stand alone.

| Flag | Required | Valid Values | Rendered Output |
| --- | --- | --- | --- |
| `--release-type=<type>` | No (warns if unset) | `android`, `ios`, `web`, `backend`, `internal`, `telegram`, `package` | Type hashtag, plus Android or iOS in the header for mobile releases |
| `--environment=<env>` | No | `dev`, `test`, `staging`, `production` | Environment hashtag and a header marker outside production |
| `--tags=<tag,...>` | No | Comma- or space-separated names | `#hotfix` per tag, after the release type and environment |
| `--organization=<name>` | No | Any name | Overrides the organization hashtag |
| `--project=<name>` | No | Any name | Overrides the header name and project hashtag |
| `--url=<url>` | No | An `http://` or `https://` URL | An `Open ↗` link or button (see [Release URL](#release-url)) |
| `--url-style=<style>` | No | `link` (default), `button` | How the release URL is shown |
| `--commit=<ref>` | No | A commit SHA, or in GitHub Actions any ref git resolves | GitHub mode: the commit to report instead of `GITHUB_SHA` (see [Commit details in GitHub Actions](#commit-details-in-github-actions)) |
| `--actor=<name>` | No | Any name, e.g. `${{ github.triggering_actor }}` | `▶️ #name` after the author, left out when it is the same hashtag as the author |
| `--step=<text>` | No | Text | Where the release is waiting or failed |
| `--note=<text>` | No | Text | Instructions in a plain quote |
| `--status=<status>` | No | `success`, `failed`, `cancelled`, `superseded`, `waiting`, `skipped` (see [Release status](#release-status)) | Status emoji and hashtag, or nothing sent for `skipped` |
| `--thread-id=<id>` | No | Positive integer | Override the [forum topic](#forum-topics) for this invocation. |
| `--silent[=<mode>]` | No | `non-prod`, `never`, `on-success`, `always` (see [Silent notifications](#silent-notifications)) | No sound for the matching messages |
| `--dry-run` | No | — | Nothing is sent: prints the `sendMessage` payload instead (see [Dry run](#dry-run)) |

## Release status

`--status` / `RELEASE_STATUS` sets the release status. Values are case-insensitive, so a workflow can pass `RELEASE_STATUS: ${{ job.status }}` or `${{ needs.<job>.result }}` as it is.

| Status | Accepted values | Emoji | Hashtag |
| --- | --- | --- | --- |
| success | `success`, `succeeded` | ✅ | `#success` |
| failed | `failed`, `failure` | 🛑 | `#failed` |
| cancelled | `cancelled`, `canceled` | ⏹️ | `#cancelled` |
| waiting | `waiting` | ✋ | `#waiting` |
| superseded | `superseded` | ⏭️ | `#superseded` |
| skipped | `skipped` | — | — |

A skipped run (for example `needs.<job>.result` of a job that did not run) sends nothing: the notifier logs one line and exits `0`, without `--dry-run` output and without Telegram credentials. Any other value fails as a configuration error.

Without a status, the source decides: `CODEBUILD_BUILD_SUCCEEDING` in AWS CodeBuild mode and the deprecated `FAILURE` in GitHub mode. Setting `FAILURE` prints a warning, and so does setting both it and a status (the status wins). Warnings name the variables, never their values.

## Waiting for approval

Use `waiting` when someone needs to act. The notice shows `Waiting at <b>Deploy / Approve</b>`
and the escaped note in a plain quote. It makes a sound unless the silent mode is `always`.
With `--status=failed`, the same step reads `Failed at <b>Deploy / Approve</b>`.

To send to another chat, set its chat ID and set or clear both topic settings for this step.
Topic IDs belong to one chat.

```sh
TELEGRAM_CHAT_ID="$APPROVERS_CHAT_ID" TELEGRAM_THREAD_ID= TELEGRAM_THREAD_MAP= \
  telegram-notify-deploy --status=waiting --step="Deploy / Approve" \
    --note="Review the change set, then approve." \
    --url=https://example.org/example-api/approve --url-style=button
```

For separate topics in the same chat, `TELEGRAM_THREAD_MAP=status.waiting:55,status.failed:77`
sends waiting notices to topic 55 and failures to 77. Alarms ignore status keys.
Older versions warn about unknown `status.*` keys and ignore them.

## Forum topics

Topic IDs belong to one chat. Configure the map alongside `TELEGRAM_CHAT_ID` in the process running the notification step. In CodeBuild, keep both Telegram thread variables out of `env.json`. The notifier still uses the [resolved release type and environment](#common), including metadata from that file.

```dotenv
TELEGRAM_THREAD_MAP=production:11,test:22,dev:22,staging:22,type.android:33,type.ios:33,type.package:44
```

With this map a production package goes to topic 44, an Android test build goes to 33, and a production web deploy goes to 11. The first matching rule wins.

1. `--thread-id=<id>`
2. `TELEGRAM_THREAD_ID`
3. A matching `tag.<name>` in the map
4. `status.<status>` for deployments (use the hashtag name without `#`)
5. `type.<release-type>` for deployments
6. The environment name in the map
7. The optional `default` key in the map

For example, `TELEGRAM_THREAD_MAP=tag.database:11,tag.availability:22,production:33`
routes a deployment or alarm tagged with both names to topic 11 in either input order.
The first matching tag in map order wins, including property insertion order in the API
object `threadMap: { "tag.database": 11, "tag.availability": 22, production: 33 }`.
Leave `TELEGRAM_THREAD_ID` unset and omit `threadId` to enable tag routing.

Only explicit custom tags participate. Generated hashtags alone never select a topic.
Each dot-separated key segment accepts ASCII letters, digits, underscores and hyphens.
Use a suffix that produces a valid hashtag. Matching uses the whole normalized hashtag,
so `tag.schema_migration` matches `Schema-Migration` and `#schema_migration`.
Equivalent keys are duplicates. Unicode hashtags still render. Older versions warn
about unknown `tag.*` keys and ignore them.

Without a match, the payload omits `message_thread_id` and Telegram posts to General or the regular chat. To leave unmatched notifications in General, omit `default` instead of setting `default:1`. A rejected topic (for example a deleted one) fails the same way as a rejected chat. The notifier never resends to another destination.

Separate `key:id` entries with commas or whitespace. Use the [supported release types and environments](#cli-flags). Unknown keys produce a warning and are ignored so a map can be shared across notifier versions. Duplicate keys, malformed entries and invalid IDs fail with a configuration error. IDs must be positive decimal integers without leading zeros and within JavaScript’s safe integer range. Blank thread variables count as unset.

Use `--dry-run` to preview the numeric `message_thread_id` without sending. In GitHub Actions, pass organization variables explicitly in the workflow step’s `env` block as in the [example](#github-actions).

## Silent notifications

A silent message is sent with the Bot API's `disable_notification: true` ([`sendMessage`](https://core.telegram.org/bots/api#sendmessage): users get a notification with no sound); a loud one omits the field.

| Mode | Silent when |
| --- | --- |
| `non-prod` (default) | The deploy succeeded, was cancelled or was superseded, and the environment is `dev`, `test` or `staging`. Production, no environment and every failure stay loud. |
| `never` (`false`, `0`) | Never: every message makes a sound. |
| `on-success` | The deploy succeeded, was cancelled or was superseded, in any environment. |
| `always` (`true`, `1`, bare `--silent`) | Always, failures included. |

The mode comes from `--silent`, then `TELEGRAM_SILENT`, then `non-prod`; an empty value counts as unset. Unlike `RELEASE_*`, it is never read from `env.json`, but the environment it checks can be (`RELEASE_ENVIRONMENT`). Any other value fails as a configuration error.

## Release URL

The deployed site, preview or release page, from `--url` / `RELEASE_URL`, shown in one of two styles from `--url-style` / `RELEASE_URL_STYLE`:

| Style | Rendered as |
| --- | --- |
| `link` (default) | `<a href="…">Open ↗</a>`, the last item of the CI line (alone on that line when there is no other item). |
| `button` | An `Open ↗` button under the message and nothing in the text: `reply_markup: { inline_keyboard: [[{ text: "Open ↗", url }]] }` ([`InlineKeyboardMarkup`](https://core.telegram.org/bots/api#inlinekeyboardmarkup)). It is sent alongside `disable_notification` and `link_preview_options`. |

Without a URL, neither is added. A URL that is not `http://` or `https://`, or a style other than `link` or `button`, fails as a configuration error before anything is sent; the style is checked even when there is no URL.

## Dry run

`--dry-run` (a flag only, with no value and no variable) reads and validates everything as usual and builds the same `sendMessage` payload, then prints it to stdout as pretty JSON, with secrets redacted, instead of sending it, and exits `0`. An invalid configuration still exits non-zero, and so does a value on the flag (`--dry-run=true`). `TELEGRAM_BOT_API_KEY` is not required; without `TELEGRAM_CHAT_ID`, the payload has no `chat_id`. In GitHub Actions the local git lookup runs too, so the payload matches a real run.

## Environment Variables

### Common

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `TELEGRAM_BOT_API_KEY` | Yes, except with `--dry-run` | — | Telegram bot token (`<id>:<secret>`). Leading/trailing whitespace is trimmed. |
| `TELEGRAM_CHAT_ID` | Yes, except with `--dry-run` | — | Target Telegram chat or channel ID. Leading/trailing whitespace is trimmed. |
| `RELEASE_TYPE` | No | — | Fallback release type if not set in `env.json` or `--release-type=`. |
| `RELEASE_ENVIRONMENT` | No | — | Fallback environment if not set in `env.json` or `--environment=`. |
| `RELEASE_TAGS` | No | — | Fallback custom tags if not set in `env.json` or `--tags=`. |
| `RELEASE_ORGANIZATION` | No | — | Organization override when absent from `env.json` and `--organization=`. |
| `RELEASE_PROJECT` | No | — | Fallback project name if not set in `env.json` or `--project=`. |
| `RELEASE_URL` | No | — | Fallback release URL if not set in `env.json` or `--url=`. |
| `RELEASE_URL_STYLE` | No | `link` | Fallback release URL style if not set in `env.json` or `--url-style=`. |
| `RELEASE_ACTOR` | No | — | Fallback actor (who started the release) if not set in `env.json` or `--actor=`. |
| `RELEASE_STEP` | No | — | Fallback for `--step`. |
| `RELEASE_NOTE` | No | — | Fallback for `--note`. |
| `RELEASE_STATUS` | No | — | Fallback [status](#release-status) if not set in `env.json` or `--status=`. |
| `TELEGRAM_THREAD_ID` | No | — | Direct forum topic ID unless overridden by `--thread-id`. |
| `TELEGRAM_THREAD_MAP` | No | — | [Forum topic](#forum-topics) map by custom tag, status, release type, environment and optional default. |
| `TELEGRAM_SILENT` | No | `non-prod` | Silent mode if `--silent` is not given. Read from the process environment only, never from `env.json`. |

**Precedence for `RELEASE_TYPE`, `RELEASE_ENVIRONMENT`, `RELEASE_TAGS`, `RELEASE_ORGANIZATION`, `RELEASE_PROJECT`, `RELEASE_URL`, `RELEASE_URL_STYLE`, `RELEASE_ACTOR`, `RELEASE_STEP`, `RELEASE_NOTE` and `RELEASE_STATUS`:**
1. `./env.json` (same key, AWS CodeBuild mode only)
2. CLI flag (`--release-type=`, `--environment=`, `--tags=`, `--organization=`, `--project=`, `--url=`, `--url-style=`, `--actor=`, `--step=`, `--note=`, `--status=`)
3. Environment variable (same name)

### GitHub / Env-Vars Mode

Outside GitHub Actions, this mode needs all four of `GITHUB_REPOSITORY`, `GIT_COMMIT_MESSAGE`, `GIT_COMMIT_AUTHOR` and `GIT_COMMIT_URL`. In GitHub Actions (`GITHUB_ACTIONS=true`) it needs only `GITHUB_REPOSITORY`, which Actions sets, and reads the rest from git.

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `GITHUB_REPOSITORY` | Yes | — | Organization and project (e.g. `owner/repo` → `#owner · #repo`). Set by GitHub Actions. |
| `GIT_COMMIT_MESSAGE` | Outside GitHub Actions | From git in GitHub Actions | Subject and body in one expandable quote. |
| `GIT_COMMIT_AUTHOR` | Outside GitHub Actions | From git in GitHub Actions | Commit author name. |
| `GIT_COMMIT_URL` | Outside GitHub Actions | Derived in GitHub Actions | URL linked from the short commit hash. |
| `GITHUB_SHA` | No | From git in GitHub Actions | The commit the run is for. Set by GitHub Actions. |
| `RELEASE_COMMIT` | No | `GITHUB_SHA` | The commit to report when `--commit=` is not given, e.g. a commit the workflow made itself. Not read in AWS CodeBuild mode. |
| `GITHUB_REF_TYPE`, `GITHUB_REF_NAME` | No | — | Branch or tag of the run. Set by GitHub Actions. |
| `GITHUB_SERVER_URL` | No | `https://github.com` | Base URL of the run and compare links. Set by GitHub Actions. |
| `GITHUB_RUN_ID`, `GITHUB_RUN_NUMBER` | No | — | Workflow run linked on the CI line, and its number shown in the link. Set by GitHub Actions. |
| `GITHUB_EVENT_BEFORE` | No | — | Previous commit for the `Diff` link. Not a default variable: set it to `${{ github.event.before }}`, the previous commit of a push event. |
| `FAILURE` | No | `0` | Deprecated: use `RELEASE_STATUS`. Numeric build outcome used when no status is set (`!Number(FAILURE)`): `0` or unset renders `✅`; any non-zero number (e.g. `1`) renders `🛑`. Non-numeric values such as `true` evaluate as `NaN` and render `✅`. Setting it prints a warning. |

#### Commit details in GitHub Actions

The reported commit is `--commit`, else `RELEASE_COMMIT`, else `GITHUB_SHA`, else `HEAD`. It takes the place of `GITHUB_SHA` for everything below and for the `Diff` link. When `GITHUB_ACTIONS` is `true`, the script fills each commit value that is unset or empty:

- `GIT_COMMIT_MESSAGE` (the whole message, multiline body included) and `GIT_COMMIT_AUTHOR` (the author name): from one `git log -1` of the reported commit, run in the current directory; the same call gives its full SHA. The job needs a checkout that contains this commit; `actions/checkout` with its default `fetch-depth: 1` fetches the commit at `GITHUB_SHA`, and a commit the workflow made itself is in its checkout.
- `GIT_COMMIT_URL`: `<GITHUB_SERVER_URL>/<GITHUB_REPOSITORY>/commit/<sha>` (`GITHUB_SERVER_URL` defaults to `https://github.com`), when both the repository and the SHA are known.

A `GIT_COMMIT_*` value set in the environment always wins over git, so any of them can be overridden. When the reported commit is a full 40-character SHA and `GIT_COMMIT_MESSAGE` and `GIT_COMMIT_AUTHOR` are both set, git is not run. `git` runs without a shell, and the SHA is passed after `--end-of-options` (git 2.24 or later), so it is never read as an option. If `git` is missing, the directory is not a repository or the commit is not there, the script prints a warning to stderr (not git's own output), the missing values stay unset and the message is sent without them.

### AWS CodeBuild Mode — Commit and Repository

The commit message and author come only from `CODEBUILD_GIT_MESSAGE` and `CODEBUILD_GIT_AUTHOR` in `./env.json`, which [codebuild-export-git-env](codebuild-export-git-env.md) writes from a source with git history. Without git history, the [CodePipeline handler](aws-codepipeline-notify.md) takes the commit from the pipeline's source action. The notifier makes no GitHub API request.

The commit line links the short hash to `https://github.com/<REPO_OWNER>/<REPO_NAME>/commit/<sha>` when both variables below are set and `<sha>` is a full 40-character commit hash that is not all zeros: `CODEBUILD_RESOLVED_SOURCE_VERSION`, the build source, or `CODEBUILD_GIT_COMMIT`, the checkout's `HEAD`, when the source revision is not such a hash. The shown hash is the first 7 characters of that SHA, even when `CODEBUILD_GIT_SHORT_COMMIT` names another commit. Without a link the commit line has no hash.

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `REPO_OWNER` | No | — | GitHub repository owner: the organization hashtag, the commit link and the `Diff` link. |
| `REPO_NAME` | No | — | GitHub repository name: the project, the commit link and the `Diff` link. |

## Behavior & Notes

- **HTTP timeout:** 10 s per request (`ETIMEDOUT` on expiry).
- **Retries & backoff:** Telegram `sendMessage` retries up to 3 attempts total on transient network errors (`ECONNRESET`, `ECONNABORTED`, `ETIMEDOUT`, `ECONNREFUSED`, `EAI_AGAIN`, `ENOTFOUND`, `EPIPE`, `UND_ERR_SOCKET`, `UND_ERR_CONNECT_TIMEOUT`, `UND_ERR_HEADERS_TIMEOUT`, `UND_ERR_BODY_TIMEOUT`), HTTP `429`, and HTTP `5xx`. Backoff delays are `1s` then `3s`. When a response specifies Telegram `parameters.retry_after` or a `Retry-After` header, that delay is used instead; if it exceeds `30s`, retries stop immediately and the error is treated as transient. Non-`429` HTTP `4xx` responses are not retried.
- **Exit codes:**
  - `0` — Message delivered (or printed by `--dry-run`), a `skipped` status (nothing is sent), **or** Telegram delivery failed with a transient error after retries (logs a warning so temporary Telegram outages do not fail builds).
  - `255` (`process.exit(-1)`) — Configuration or non-transient error: missing `TELEGRAM_BOT_API_KEY` or `TELEGRAM_CHAT_ID` without `--dry-run`, invalid `--release-type`, `--environment`, `--status`, silent mode, thread ID or map, release URL or URL style, missing/invalid `./env.json`, non-`429` Telegram HTTP `4xx`, or Telegram HTTP `200` with `ok: false`.
- **Secret redaction:** `TELEGRAM_BOT_API_KEY` and `BOT_API_KEY` (a stale token that is not read as a credential), both when set (raw, trimmed, URL-encoded), `GITHUB_AUTH_TOKEN` (not read, but a token left in a build is redacted raw, trimmed and base64-encoded), `/bot<token>` URL paths, and `Authorization` / `Proxy-Authorization` headers are redacted to `[REDACTED]` in all warnings, error logs and `--dry-run` output. Raw `fetch` error internals are stripped.
- **HTML formatting & truncation:** Messages use Telegram `parse_mode: "HTML"` with link previews disabled (`link_preview_options: { is_disabled: true }`). Project name, version, branch, commit author, commit message and every URL and value in a link are HTML-escaped. Commit messages longer than 3000 UTF-16 code units are shortened before HTML escaping to at most 2999 units plus `…`, preserving surrogate pairs.

## Examples

### Local preview (`--dry-run`)

```bash
GIT_COMMIT_MESSAGE="feat: new checkout" GIT_COMMIT_AUTHOR="Jane Doe" \
GIT_COMMIT_URL="https://github.com/org/repo/commit/a1b2c3d" GITHUB_REPOSITORY="org/repo" \
  telegram-notify-deploy --dry-run --release-type=web --environment=staging --url=https://staging.example.com
```

### AWS CodeBuild (`buildspec.yml`)

```yaml
phases:
  post_build:
    commands:
      - codebuild-export-git-env > env.json
      - telegram-notify-deploy --release-type=backend --environment=production
```

Configure `TELEGRAM_BOT_API_KEY`, `TELEGRAM_CHAT_ID` (and optionally `REPO_OWNER`, `REPO_NAME`) in the CodeBuild project environment.

### GitHub Actions

The commit message, author and link come from the checkout (see [Commit details in GitHub Actions](#commit-details-in-github-actions)).

```yaml
- uses: actions/checkout@v7
  with:
    persist-credentials: false

# ... build and deploy steps ...

- name: Notify Telegram
  if: always()
  env:
    TELEGRAM_BOT_API_KEY: ${{ secrets.TELEGRAM_BOT_API_KEY }}
    TELEGRAM_CHAT_ID: ${{ secrets.TELEGRAM_CHAT_ID }}
    TELEGRAM_THREAD_MAP: ${{ vars.TELEGRAM_THREAD_MAP }}
    GITHUB_EVENT_BEFORE: ${{ github.event.before }}
    RELEASE_STATUS: ${{ job.status }}
  run: telegram-notify-deploy --release-type=web --environment=staging
```
