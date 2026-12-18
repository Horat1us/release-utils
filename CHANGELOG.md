# Changelog

## [7.3.0] - 2026-12-19

### Added
- [`aws/ecr-protect-images`](docs/aws-ecr-protect-images.md) maintains per-service ECR tags for active ECS deployments and earlier successful releases (#165).

## [7.2.0] - 2026-12-18

### Added
- [`sendAlarmNotice`](docs/telegram-notify.md#alarm-notices) sends Telegram alarm state changes and distinguishes recovery from an initial OK ([#137](https://github.com/horat1us-oss/release-utils/issues/137)).
- [`notify/aws-cloudwatch`](docs/aws-cloudwatch-notify.md) handles CloudWatch alarm state changes in Lambda and sends Telegram notices ([#138](https://github.com/horat1us-oss/release-utils/issues/138)).
- [`tag.<name>` topic keys](docs/telegram-notify.md#forum-topics) route Telegram notices by custom tag. CodePipeline reads `NotificationTags` from the pipeline ([#139](https://github.com/horat1us-oss/release-utils/issues/139)).
- `sendAlarmNotice` accepts `replyTo`. The [CloudWatch handler](docs/aws-cloudwatch-notify.md#recovery-replies) can remember the alarm message and reply on recovery ([#148](https://github.com/horat1us-oss/release-utils/issues/148)).
- [Waiting notices](docs/telegram-notify.md#waiting-for-approval) show a step and note. Deployment topics can match the release status ([#150](https://github.com/horat1us-oss/release-utils/issues/150)).
- [CodePipeline manual approvals](docs/aws-codepipeline-notify.md#manual-approvals) send waiting notices with an optional separate chat and topic ([#151](https://github.com/horat1us-oss/release-utils/issues/151)).
- [`commit-format`](docs/commit-format.md) checks pull request titles with the exported `parseSubject` parser (#156).
- [`release-changes`](docs/release-changes.md) lists first-parent changes since a tag or explicit ref as JSON (#157).
- [Deploy notices](docs/telegram-notify.md#release-changes) group release changes and link to the full comparison (#158).
- [`release-changes --format=markdown`](docs/release-changes.md#github-release-notes) writes GitHub Release notes (#159).

### Changed
- The package publish workflow reports a staged release as `#waiting` at `npm / Approve`, instead of a success linking to the npm version page, which returns 404 until approval. A second job polls the registry for up to 5.5 hours. Once the release is approved, one job sends the success notice with that link and the changes since the previous tag, and another creates the GitHub Release with its notes from `release-changes --format=markdown`.

### Fixed
- `checkEnvironment` now rejects inherited names such as `constructor` for both deployment and alarm notices.

## [7.1.0] - 2026-12-17

### Added
- `docker-build` accepts a whitespace-separated list of environment variable names in `DOCKER_BUILD_SECRETS`. For example, `DOCKER_BUILD_SECRETS=NPM_TOKEN` lets a Dockerfile mount the token during dependency installation. Missing or empty secrets fail the build. Checking or reusing an existing image needs no build secrets. See [build secrets](docs/docker-build.md#build-secrets).

## [7.0.0] - 2026-12-17

### Breaking Changes
- `telegram-notify-deploy` in AWS CodeBuild mode no longer looks the commit up on GitHub, deprecated in 6.0.0: it makes no GitHub API request and prints no `GITHUB_AUTH_TOKEN` warning. The commit message and author come only from `CODEBUILD_GIT_MESSAGE` and `CODEBUILD_GIT_AUTHOR` in `env.json`, which `codebuild-export-git-env` writes from a source with git history; a source without history can use the [CodePipeline handler](docs/aws-codepipeline-notify.md). The commit line links the short hash to `https://github.com/<REPO_OWNER>/<REPO_NAME>/commit/<sha>`, built without a request when both variables are set and `CODEBUILD_RESOLVED_SOURCE_VERSION`, else `CODEBUILD_GIT_COMMIT`, is a full commit SHA; otherwise the line has no hash, and the header still falls back to it (#131). Remove `GITHUB_AUTH_TOKEN` from the build: it is ignored, and a leftover token is still redacted from output. `REPO_OWNER` and `REPO_NAME` keep giving the organization, project and `Diff` link (#113).

### Removed
- `docker-build-nginx` (`docker/nginx/build.sh`), deprecated in 6.2.0. Commit a `Dockerfile` and build it with `CONTAINER_NAME=nginx docker-build <directory> Dockerfile`, which logs in, pushes and writes `imagedefinitions.json` the same way. For the static `bobra/nginx` setup it built:
  ```dockerfile
  FROM docker.io/bobra/nginx:<version>-static
  COPY . /static/
  # fallback file other than /index.html, or a base path such as /cabinet:
  # RUN static-fallback /404.html
  ```
  [The 6.2.0 guide](https://github.com/horat1us-oss/release-utils/blob/v6.2.0/docs/docker-nginx.md#migrating-to-docker-build) has the `Dockerfile` for each mode (#120).

### Added
- The CodePipeline handler reads the organization from the `ReleaseOrganization` pipeline tag, or from the tag named by `RELEASE_ORGANIZATION_TAG`, so a run that fails at the source action still has an organization hashtag. `RELEASE_ORGANIZATION` still wins over the tag; without the tag, or with an empty value, the organization is the repository owner as before. See [the guide](docs/aws-codepipeline-notify.md#where-the-notice-comes-from) (#124).
- `export-json-env [file] [--prefix META_] [--output github-env|stdout]` exports the top-level string, number and boolean fields of a JSON object (default `./meta.json`) as `<PREFIX><KEY>` variables: to `$GITHUB_ENV` in GitHub's multiline form with a random delimiter, or as `export NAME='value'` lines for `eval`. The prefix is required, keys become upper snake case, and colliding names, inexact numbers and unreadable files are errors; `null`, arrays and objects are skipped with a warning. See [the guide](docs/export-json-env.md) (#82).
- `docker-build` reads `.name` and `.version` from `meta.json` when there is no `package.json`, so a project versioned by `meta.json` gets its image name and (outside CodeBuild) its tag without settings. A project with a `meta.json`, no `package.json` and no `IMAGE_REPOSITORY` gets its image name from `meta.json` instead of the directory name: set `IMAGE_REPOSITORY` to keep the old one. `IMAGE_TAG_SOURCE=meta.json` (or `package.json`) tags from that file's `.version`, in CodeBuild too (#70).
- `docker-build` pushes `:latest` after the versioned tag with `DOCKER_PUSH_LATEST=1`, skips the build and push of an image the registry already has with `DOCKER_SKIP_IF_EXISTS=1` (still writing `imagedefinitions.json`), and with `--check-only` only checks for the image: exit `0` if it exists, `1` if not. See [the guide](docs/docker-build.md).
- `docker-build` appends the checked-out commit to a generated tag with `IMAGE_TAG_GIT_SHA=1` (`1.2.3-<full SHA>`), so two commits with one version get different images and `DOCKER_SKIP_IF_EXISTS` reuses only the same commit's image. The commit is resolved with `git` before any registry access, and the build fails when there is none; an explicit `IMAGE_TAG` is used as is and needs no Git. See [the guide](docs/docker-build.md) (#133).

## [6.2.0] - 2026-12-16

### Deprecated
- `docker-build-nginx`: it prints a warning on stderr and still builds. Commit a `Dockerfile` starting from `bobra/nginx:<version>-static` and build it with `CONTAINER_NAME=nginx docker-build <directory> Dockerfile`, so the base image tag lives in your repository instead of in this package. [The guide](https://github.com/horat1us-oss/release-utils/blob/v6.2.0/docs/docker-nginx.md#migrating-to-docker-build) has the `Dockerfile` for each mode (#119).

## [6.1.0] - 2026-12-16

### Added
- The CodePipeline handler reads the project from the `ReleaseProject` pipeline tag, or from the tag named by `RELEASE_PROJECT_TAG`, so pipelines that build from one repository are reported under their own names. The tag sets the header and the project hashtag; the organization and the links still come from the source action. Without the tag, or with an empty value, the project is the repository name as before. See [the guide](docs/aws-codepipeline-notify.md#where-the-notice-comes-from) (#121).

## [6.0.0] - 2026-12-16

### Breaking Changes
- Telegram previews in 6.0.0 start with the outcome, project name, mobile platform when applicable, and version, branch or short hash (e.g. `🛑🧪 personal-area 2026.12.8`). The hashtag lines no longer include release type or environment emojis. Only dev, test and staging show an environment marker in the header (#102).
- Update parsers to read the status from the classification line (e.g. `#failed · #web · #test`) and the commit subject from the expandable quote that also contains the body. The inline release link label changes from `Open` to `Open ↗`.
- Replace saved searches for `#example_org_personal_area` with the independent tags `#example_org` and `#personal_area`.
- CodeBuild displays `REPO_NAME` when available. Set `--project` or `RELEASE_PROJECT` to retain a build-specific name.
- Only the documented entry points can be imported: `@horat1us/release-utils/notify` and `@horat1us/release-utils/package.json`. `package.json` drops `main`, so `import "@horat1us/release-utils"` fails instead of running the release command, and every other file path (such as `notify/config.mjs`) is rejected with `ERR_PACKAGE_PATH_NOT_EXPORTED`. The bins are unchanged (#109).
- `telegram-notify-deploy` reads Telegram credentials only from `TELEGRAM_BOT_API_KEY` and `TELEGRAM_CHAT_ID`. The deprecated fallbacks `BOT_API_KEY` and `CHAT_ID`, and their deprecation warnings, are removed. Rename `BOT_API_KEY` to `TELEGRAM_BOT_API_KEY` and `CHAT_ID` to `TELEGRAM_CHAT_ID`; without them the notifier exits with a configuration error naming the missing variable (#55). A leftover `BOT_API_KEY` is still redacted from output.

Preview the [message format](docs/telegram-notify.md#message-format) in CI with `telegram-notify-deploy --dry-run --release-type=package --environment=production` before updating consumers.

### Added
- `sendDeployNotice(deployment, options)` from `@horat1us/release-utils/notify` sends one deploy notice from explicit values, without `process.env`, files or a commit lookup. It renders, routes, silences and redacts like `telegram-notify-deploy`, and rejects with `error.transient === true` on a Telegram outage. See [the API](docs/telegram-notify.md#api) (#109).
- `telegram-notify-deploy` accepts `--organization` or `RELEASE_ORGANIZATION` to override the organization hashtag without changing repository links or commit lookups. `codebuild-export-git-env` forwards `RELEASE_ORGANIZATION` to `env.json`.
- `telegram-notify-deploy` reports cancelled and superseded runs with `--status=<status>` / `RELEASE_STATUS`: `success` (or `succeeded`), `failed` (or `failure`), `cancelled` (or `canceled`) and `superseded`, case-insensitive, so a workflow can pass `${{ job.status }}` as it is. The header shows ⏹️ or ⏭️ and the classification line starts with `#cancelled` or `#superseded`. These runs are silent whenever a successful run would be; failures stay loud. `skipped` sends nothing and exits `0`, even without Telegram credentials; any other value exits `255`. Read from `env.json` first, then the flag, then the variable; `codebuild-export-git-env` passes `RELEASE_STATUS` through to `env.json`. Without a status, `FAILURE` (GitHub) and `CODEBUILD_BUILD_SUCCEEDING` (CodeBuild) decide as before (#105).
- A failed notice can show the failed step on its own line right after the header (`Failed at Deploy`), and the CI line renders any CI run as its first item: an optional provider, a label linked to the run URL, an optional number and an optional duration. AWS CodeBuild and GitHub Actions render exactly as before (#110).
- `@horat1us/release-utils/notify/aws-codepipeline` exports `handler(event)`, an AWS Lambda handler for CodePipeline execution state changes. It sends a success, failed, cancelled or superseded notice with the commit, version, failed step, Diff, run link and duration read from the CodePipeline API, without a GitHub token. Telegram settings come from the function's environment or from Parameter Store. `@aws-sdk/client-codepipeline` and `@aws-sdk/client-ssm` are optional peer dependencies. See [the guide](docs/aws-codepipeline-notify.md) (#111).

### Deprecated
- `FAILURE` for `telegram-notify-deploy`: use `RELEASE_STATUS` (e.g. `RELEASE_STATUS: ${{ job.status }}`). It still works when no status is set, but setting it prints a warning, and so does setting both (the status wins).
- The GitHub commit lookup of `telegram-notify-deploy` in AWS CodeBuild mode and its `GITHUB_AUTH_TOKEN`: setting the token prints a warning naming the variable, and the lookup still runs. Take the commit from git history in `env.json` (`codebuild-export-git-env` writes `CODEBUILD_GIT_MESSAGE` and `CODEBUILD_GIT_AUTHOR`) or from the CodePipeline handler. `REPO_OWNER` and `REPO_NAME` are not deprecated (#112).

### Fixed
- CodeBuild shows `CODEBUILD_GIT_MESSAGE` even when the artifact lacks `CODEBUILD_GIT_AUTHOR` and GitHub provides no commit details.

### Removed
- `utils/send-notification.mjs` (#92). It stops working as a script path and as an import path. The four wrappers that defaulted `secrets` to `collectSecrets()` are gone with it.
- `aws/codebuild/export-git-env.sh` (#98). It stops working as a script path.

| 5.x | 6.0.0 |
| --- | --- |
| `./utils/send-notification.mjs` (script path) | `telegram-notify-deploy` bin, or `./notify/index.mjs` |
| `sendNotification` | `sendDeployNotice` from `@horat1us/release-utils/notify`, or the `telegram-notify-deploy` bin |
| `collectSecrets`, `toHashtag` | Internal helpers; not importable through the package name |
| `redactSecrets`, `createSafeHttpError`, `formatErrorForLog`, `withRetry` | Internal helpers; not importable through the package name. `sendDeployNotice` redacts the bot key itself |
| `./aws/codebuild/export-git-env.sh` (script path) | `codebuild-export-git-env` bin, or `./aws/codebuild/export-git-env.mjs` |

## [5.2.0] - 2026-12-15

### Added
- `telegram-notify-deploy` can send to a Telegram forum topic by ID (`--thread-id` or `TELEGRAM_THREAD_ID`) or choose a topic by release type, environment or default via `TELEGRAM_THREAD_MAP` (#47). Without these settings the payload is unchanged.
- The package publish workflow passes the optional GitHub Actions variable `TELEGRAM_THREAD_MAP` to the notifier so `type.package` can route publish results to a dedicated topic.

## [5.1.0] - 2026-12-13

### Added
- `telegram-notify-deploy`: `--actor=<name>` / `RELEASE_ACTOR` shows who started the release as `▶️ #name` after the author on the commit line (e.g. `RELEASE_ACTOR: ${{ github.triggering_actor }}`), left out when it is the same hashtag as the author. Read from `env.json` first, then the flag, then the variable; `codebuild-export-git-env` passes `RELEASE_ACTOR` through to `env.json`. A notice without it is unchanged.
- `telegram-notify-deploy`: `--commit=<ref>` / `RELEASE_COMMIT` report another commit than `GITHUB_SHA` in GitHub mode, such as one the workflow made itself. In GitHub Actions the message, author, short hash, commit link and `Diff` head all come from it (explicit `GIT_COMMIT_*` values still win), and any ref git resolves is accepted, the link using its full SHA. Outside GitHub Actions it sets the `Diff` head.

### Changed
- `telegram-notify-deploy` lives in `notify/` with the entry `notify/index.mjs`; the generic secret redaction and HTTP timeout/retry helpers are in `utils/redact.mjs` and `utils/http.mjs`. Behaviour is unchanged.
- `codebuild-export-git-env` is a Node.js script, `aws/codebuild/export-git-env.mjs`, and needs no `bash`, `sed` or `awk`. Its JSON output is unchanged, except on a detached `HEAD` and for `CODEBUILD_BUILD_URL` (see Fixed).

### Fixed
- `docker-build-nginx` with `NGINX_BASE_PATH`: the fallback file (at the base path and as the SPA fallback for any route), `.html` files and `.json` files are sent with `Cache-Control: no-cache`, as in root-serve mode, so browsers no longer reuse an old entry page after a deploy. A `.json` request with a `?v=` query is cached for a year, also as in root-serve mode.
- `telegram-notify-deploy`: the short hash is taken from the commit URL when it has a `/commit/<sha>` part, so the hash and its link always name the same commit. This changes the hash where an explicit `GIT_COMMIT_URL` named another commit than `GITHUB_SHA`, and in AWS CodeBuild where the build committed after checkout: the hash is now that of `CODEBUILD_RESOLVED_SOURCE_VERSION`, which the link and `Diff` already used, instead of the checkout's `HEAD`.
- `codebuild-export-git-env`: on a detached `HEAD`, `CODEBUILD_GIT_BRANCH` is the branch of `CODEBUILD_WEBHOOK_HEAD_REF` when it is a `refs/heads/` ref, then the first local or `origin/*` branch containing `HEAD`, and never `HEAD` itself (from `origin/HEAD`).
- `codebuild-export-git-env`: `CODEBUILD_BUILD_URL` takes the region from `AWS_REGION` when `AWS_DEFAULT_REGION` is unset, and is `""` instead of a broken `https://.console.aws.amazon.com/...` link when there is no region or `CODEBUILD_BUILD_ID`.

### Deprecated
- `utils/send-notification.mjs` as a script path and as an import path still works and is removed in 6.0.0; run the `telegram-notify-deploy` bin or `notify/index.mjs`, and import `sendNotification` from `notify/index.mjs`, `collectSecrets` from `notify/config.mjs` and `toHashtag` from `notify/format.mjs`. `redactSecrets`, `createSafeHttpError`, `formatErrorForLog` and `withRetry` are in `utils/redact.mjs` and `utils/http.mjs`, where `secrets` is passed explicitly.
- `aws/codebuild/export-git-env.sh` as a script path still works and is removed in 6.0.0; run the `codebuild-export-git-env` bin or `aws/codebuild/export-git-env.mjs`.

## [5.0.0] - 2026-12-13

### Breaking Changes
- `codebuild-export-git-env` (`aws/codebuild/export-git-env.sh`): no longer dumps all of `process.env` to stdout. Output is now restricted to a strict fixed allowlist of non-secret Git, AWS CodeBuild, and release metadata variables:
  - Derived: `CI`, `CODEBUILD`, `CODEBUILD_ACCOUNT_ID`, `CODEBUILD_GIT_AUTHOR`, `CODEBUILD_GIT_AUTHOR_EMAIL`, `CODEBUILD_GIT_BRANCH`, `CODEBUILD_GIT_COMMIT`, `CODEBUILD_GIT_MESSAGE`, `CODEBUILD_GIT_SHORT_COMMIT`, `CODEBUILD_GIT_TAG`, `CODEBUILD_PROJECT`, `CODEBUILD_PULL_REQUEST`, `CODEBUILD_BUILD_URL`
  - Passed through when present: `CODEBUILD_BUILD_ID`, `CODEBUILD_BUILD_NUMBER`, `CODEBUILD_BUILD_SUCCEEDING`, `CODEBUILD_INITIATOR`, `CODEBUILD_LOG_PATH`, `CODEBUILD_RESOLVED_SOURCE_VERSION`, `CODEBUILD_SOURCE_VERSION`, `CODEBUILD_SRC_DIR`, `CODEBUILD_START_TIME`, `CODEBUILD_WEBHOOK_ACTOR_ACCOUNT_ID`, `CODEBUILD_WEBHOOK_BASE_REF`, `CODEBUILD_WEBHOOK_EVENT`, `CODEBUILD_WEBHOOK_HEAD_REF`, `CODEBUILD_WEBHOOK_MERGE_COMMIT`, `CODEBUILD_WEBHOOK_PREV_COMMIT`, `CODEBUILD_WEBHOOK_TRIGGER`, `AWS_DEFAULT_REGION`, `AWS_REGION`, `RELEASE_TYPE`, `RELEASE_ENVIRONMENT`, `RELEASE_TAGS`, `RELEASE_PROJECT`, `RELEASE_URL`, `RELEASE_URL_STYLE`, `META_VERSION`
  - Builds that previously relied on arbitrary custom environment variables being copied into `env.json` must pass them explicitly via other means.
- `telegram-notify-deploy`: new compact message layout with Telegram hashtags. Line 1 is the status (`✅ #success` / `🛑 #failed`), the project as a bold hashtag and the `META_VERSION`; line 2 the release type, environment and custom tags (`🌐 #web · 🚀 #production`); line 3 the short commit hash linked to the commit and `👤 #author`; then the commit subject, with the rest of the message in an expandable quote only when there is one. The `Project …`, `[Label]`, `Environment:`, `Version:` and `Commit. Author:` texts are gone, so anything that parses these messages must be updated. Names become hashtags by lowercasing and joining words with `_` (`example-org/personal-area` → `#example_org_personal_area`); a project or author that would be empty or all digits is shown as plain text.
- `telegram-notify-deploy`: exits `0` with a warning when the notification fails only because of transient network/server errors after retries, so a finished deploy no longer fails the build. Configuration errors (Telegram HTTP 4xx, `ok: false`, bad arguments, missing `env.json`) still exit non-zero. A failed GitHub commit lookup, including HTTP 4xx, is only a warning.
- `release`: the script is now `release.mjs` (was `release.js`). Breaking for anyone who runs the file by path; the `release` bin name is unchanged.
- `aws-ecs-deploy` is rewritten in Node.js as `aws/ecs/deploy.mjs`; `aws/ecs/deploy.sh` is gone, so callers that run the script by path must switch to the `aws-ecs-deploy` bin or the new path. With no flags it still deploys `./imagedefinitions.json` with `ECS_CLUSTER`, `ECS_TASK_FAMILY`, `ECS_SERVICE_NAME` and `AWS_DEFAULT_REGION`, with these differences:
  - New flags `--cluster`, `--task-family`, `--service`, `--region` (over the env variables; the region falls back to `AWS_REGION` and is omitted when unset) and `--image <uri>` (first container, no `imagedefinitions.json`). Unknown flags, empty flag values and missing values exit `1` before any `aws` call.
  - The `imagedefinitions.json` entry now updates the container with the same name, and the first container only when no name matches (4.x always updated the first).
  - The task definition reaches `register-task-definition` through a `0600` temp file (`--cli-input-json file://`) instead of the command line, and `deregisteredAt` / `deleteRequestedAt` are stripped too.
- `aws-ecs-deploy`: an `imagedefinitions.json` with several entries is now applied in full, each entry to the container of the same name, where 4.x used only the first entry. An entry whose name matches no container, or that has no `imageUri`, is an error before anything is registered.
- `telegram-notify-deploy`: successful deploys to `dev`, `test` and `staging` are now sent silently (Telegram `disable_notification`, no sound). Production, deploys without an environment and every failure stay loud. Use `--silent=never` or `TELEGRAM_SILENT=never` to keep every message loud.
- Node.js 22 or later is required: `package.json` declares `"engines": { "node": ">=22" }`, and CI tests Node.js 22, 24 and 26. Node.js 18 and 20 are end-of-life. `npm` only warns (`EBADENGINE`) on an older Node.js unless `engine-strict` is set.
- `docker-start-nginx` and `docker-stop-nginx` are removed (see Removed).
- `docker-build-nginx`: a `FALLBACK_FILE` or `NGINX_BASE_PATH` with characters other than `A-Z a-z 0-9 . _ / -` exits `1` (see Security).
- `telegram-notify-deploy` no longer reads `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` by default; set `NODE_USE_ENV_PROXY=1` (Node.js 22.21.0+ or 24.0.0+) to use them (see Removed).

### Added
- `telegram-notify-deploy`: 10 s request timeout; up to 3 attempts on network errors, HTTP 429 (honoring `retry_after` / `Retry-After`; a requested wait over 30 s stops retrying) and 5xx. A retried message may rarely be delivered twice.
- `telegram-notify-deploy`: `package` release type (📦) for library and package releases, accepted by `--release-type=`, `RELEASE_TYPE` and `env.json`.
- `telegram-notify-deploy`: a failed GitHub commit lookup now falls back to `CODEBUILD_GIT_MESSAGE` / `CODEBUILD_GIT_AUTHOR` instead of aborting.
- `docker-build-nginx`: `CONTAINER_NAME` (default `nginx`), `NGINX_BASE_IMAGE` (overrides the digest-pinned base image) and `NGINX_STATIC_CONF` (installs your own file as `/etc/nginx/static.conf`, through a BuildKit named build context, without writing into your directories).
- `docker-build` and `docker-build-nginx`: when `DOCKER_LOGIN` and `DOCKER_PASSWORD` are both set, log in to Docker Hub with `--password-stdin` before the build.
- `telegram-notify-deploy`: `--tags=<tag,...>` / `RELEASE_TAGS` add custom hashtags (comma- or space-separated, deduplicated), and `--project=<name>` / `RELEASE_PROJECT` replace the CI project name. Both read `env.json` first, then the flag, then the variable; `codebuild-export-git-env` passes `RELEASE_TAGS` and `RELEASE_PROJECT` through to `env.json`.
- `aws-ecs-deploy`: `--container <name>=<uri>` and `--replace-image <repo>=<uri>` (both repeatable) update containers by name or by image repository, and `--image-definitions <path>` applies an `imagedefinitions.json` with several entries, matched by container name. Combined options apply in a fixed order: the definitions file, `--image`, `--container`, `--replace-image`.
- `aws-ecs-deploy`: `--dry-run` prints the image changes without registering anything, `--force-new-deployment` is passed to `update-service`, and `--wait` waits with `aws ecs wait services-stable`.
- `telegram-notify-deploy`: the branch on line 3, the git tag as the version when there is no `META_VERSION`, the build duration on the CodeBuild link, a `GitHub Actions #<run number>` link to the workflow run, and a `Diff` compare link when the previous commit is known (`CODEBUILD_WEBHOOK_PREV_COMMIT`, or `GITHUB_EVENT_BEFORE` set by the workflow to `${{ github.event.before }}`). The trailing period after the CodeBuild link is gone.
- `telegram-notify-deploy`: `--silent[=<mode>]` / `TELEGRAM_SILENT` choose which messages are silent: `non-prod` (default), `never` (`false`, `0`), `on-success`, `always` (`true`, `1`, bare `--silent`). The flag wins over the variable; `env.json` is not read. An invalid mode exits non-zero.
- `telegram-notify-deploy`: `--url=<url>` / `RELEASE_URL` add the release URL (`http://` or `https://` only) as an `Open` link on the CI line, or with `--url-style=button` / `RELEASE_URL_STYLE=button` as an `Open ↗` inline keyboard button instead (`--url-style=link` is the default). Both read `env.json` first, then the flag, then the variable; an invalid URL or style exits non-zero before anything is sent. `codebuild-export-git-env` passes `RELEASE_URL` and `RELEASE_URL_STYLE` through to `env.json`.
- `telegram-notify-deploy`: `--dry-run` validates the configuration and prints the `sendMessage` payload as JSON, with secrets redacted, instead of sending it; no `TELEGRAM_BOT_API_KEY` is needed. Invalid configuration still exits non-zero.
- `.github/workflows/publish.yml`: a `notify` job sends a Telegram notification with `telegram-notify-deploy` when the `publish` job succeeds or fails (`#package`, `#production`; on success also `#staged` and an `Open` link to the npm version page, which returns 404 until a maintainer approves the staged release). It needs the `TELEGRAM_BOT_API_KEY` and `TELEGRAM_CHAT_ID` repository secrets and skips with a notice when either is empty.
- `telegram-notify-deploy`: in GitHub Actions (`GITHUB_ACTIONS=true`), unset `GIT_COMMIT_MESSAGE`, `GIT_COMMIT_AUTHOR` and `GITHUB_SHA` are read from the local git checkout (`GITHUB_SHA`, else `HEAD`) and `GIT_COMMIT_URL` is derived from `GITHUB_SERVER_URL`, `GITHUB_REPOSITORY` and the SHA, so workflows no longer need a step that exports them. Explicit values win; when git or the commit is unavailable the message is sent without them.

### Security
- `telegram-notify-deploy` (`utils/send-notification.mjs`): prevent `TELEGRAM_BOT_API_KEY` / `BOT_API_KEY` and `GITHUB_AUTH_TOKEN` leaks on failed HTTP requests: errors are rebuilt as plain `Error` instances that keep only the HTTP status and the API's error description, or the network error code and message (no URL, headers or `cause`), with secrets redacted, and the top-level error handler redacts secrets too.
- `docker-build` (`docker/build.sh`): remove bash xtrace (`-x`) and export/pass `DOCKER_BUILD_ARGS` by name (`--build-arg "$ARG"`) so build-arg values are not exposed in command-line arguments or build logs.
- `aws-ecs-deploy` (`aws/ecs/deploy.mjs`): never prints the task definition JSON or container `environment` values, and passes the task definition through a `0600` temp file instead of the command line.
- `docker-build-nginx` (`docker/nginx/build.sh`): pin the `docker.io/bobra/nginx:1.31.4.4` base image by its multi-arch (`linux/amd64`, `linux/arm64`) index digest, so a re-pushed tag cannot change the image builds use.
- `docker-build-nginx` (`docker/nginx/build.sh`): remove bash xtrace (`-x`) and quote expansions; `FALLBACK_FILE` and `NGINX_BASE_PATH` may contain only `A-Z a-z 0-9 . _ / -`, so they cannot inject into the generated Dockerfile's `sed` / `printf`.
- `docker-build` and `docker-build-nginx`: the `DOCKER_PASSWORD` login passes the password through stdin only, never in command-line arguments or logs.

### Changed
- `telegram-notify-deploy`: messages are sent with link previews disabled (`link_preview_options: { is_disabled: true }`), so commit and CodeBuild links no longer add a preview card.
- `package.json` gets a `files` allowlist (`release.mjs`, `utils/`, `aws/`, `docker/`), so the npm package ships only the bin scripts and their modules plus `package.json`, `README.md` and `LICENSE`; `tests/`, `.github/` and `CHANGELOG.md` are no longer published.
- `telegram-notify-deploy`: reads the bot token from `TELEGRAM_BOT_API_KEY` and the chat from `TELEGRAM_CHAT_ID`. Values are trimmed, and an empty value counts as unset. A missing value fails with `Missing required environment variable TELEGRAM_…`. Secret redaction covers both `TELEGRAM_BOT_API_KEY` and `BOT_API_KEY`.
- Repository moved to [horat1us-oss/release-utils](https://github.com/horat1us-oss/release-utils); `package.json` `repository`, `bugs` and `homepage` point there. The npm package name is unchanged.

### Deprecated
- `telegram-notify-deploy`: `BOT_API_KEY` and `CHAT_ID`, which are removed in 6.0.0. They still work as fallbacks with a warning; setting both a new and an old name uses the new one and also warns.

### Removed
- `axios` dependency: `telegram-notify-deploy` uses the built-in `fetch`, so the package has no runtime dependencies.
- `telegram-notify-deploy` no longer reads `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` by default. Node's `fetch` uses them only with `NODE_USE_ENV_PROXY=1`, available since Node.js 22.21.0 and 24.0.0.
- `docker-start-nginx` and `docker-stop-nginx` (`docker/nginx/start.sh`, `docker/nginx/stop.sh`): local preview helpers, not CI/release tools; no known consumer uses them. To get the same container, run:
  ```bash
  docker build -t <name>:<tag> -f- <directory> <<'EOF'
  FROM docker.io/bobra/nginx:1.31.4.4@sha256:66aef2a3ddd4028eaa78fa333ca384943a99e92aa43c0e8eeffc3e8aa483afea
  COPY . /static/
  RUN sed -i 's/php.conf/static.conf/' /etc/nginx/nginx.conf
  EOF
  docker run -d -p 6543:80 --name <name> <name>:<tag>   # was docker-start-nginx
  docker rm -f <name>                                   # was docker-stop-nginx
  ```
- `jq` and `bash` are no longer needed by `aws-ecs-deploy`.

### Fixed
- `release` runs again: a plain `#!/usr/bin/env node` shebang and `.mjs` extensions on relative imports (it failed with `ERR_MODULE_NOT_FOUND`).
- `release` (`utils/git.mjs`): git runs through `execFileSync` without a shell, so a commit message with `'`, `$VAR` or `$(...)` is committed literally instead of breaking or being executed; a repository without tags gives the "No file or git tag to update!" error instead of a git failure.
- `release`: `meta.json` / `package.json` keep a trailing newline, and exit codes are `1`, `2`, `3` instead of `-1`, `-2`, `-3` (`255`, `254`, `253`).
- `aws-ecs-deploy` (`aws/ecs/deploy.mjs`): validates `imagedefinitions.json` before calling AWS and the AWS responses after; a failed `aws ecs` call stops the deploy with its exit code.
- `telegram-notify-deploy` (AWS mode): an explicit `META_VERSION` in `env.json` wins over `meta.json`, and a `meta.json` without a string `version` no longer clears it; the version is `META_VERSION`, else `meta.json`'s `version`, else the git tag. `codebuild-export-git-env` passes `META_VERSION` through to `env.json`, so a buildspec can set it.

## [4.12.0] - 2026-04-16

### Added
- `send-notification`: new optional `--environment` CLI flag and `RELEASE_ENVIRONMENT` env variable (values: `dev`, `test`, `staging`, `production`)
- When provided, a `Environment: <emoji> <label>.` line is included in the Telegram message, placed before the version line
- Resolution priority: `env.json` field → `--environment=<value>` CLI argument → `RELEASE_ENVIRONMENT` environment variable
