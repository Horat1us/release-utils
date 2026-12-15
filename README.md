# @horat1us/release-utils

CLI utilities for building Docker images, deploying to AWS ECS, exporting AWS CodeBuild Git metadata, sending Telegram deploy notifications, and bumping release versions.

## Requirements

- **Node.js** 22 or later
- Module-specific CLI tools (only needed for the corresponding commands): `bash`, `docker`, `aws` (AWS CLI), `jq`, `git`

## Installation

Install globally so all commands are available in `PATH`:

```bash
npm install -g @horat1us/release-utils
```

Or run any command on demand with `npx`:

```bash
npx --package @horat1us/release-utils <command>
```

## Modules

| Command | Script | Description | Documentation |
|---|---|---|---|
| `telegram-notify-deploy` | `notify/index.mjs` | Send build and deploy status notifications to Telegram | [docs/telegram-notify.md](docs/telegram-notify.md) |
| `codebuild-export-git-env` | `aws/codebuild/export-git-env.mjs` | Export allowlisted Git and AWS CodeBuild metadata as JSON | [docs/codebuild-export-git-env.md](docs/codebuild-export-git-env.md) |
| `docker-build` | `docker/build.sh` | Build and push a Docker image using the project's `Dockerfile` | [docs/docker-build.md](docs/docker-build.md) |
| `docker-build-nginx` | `docker/nginx/build.sh` | Build and push an nginx static/SPA Docker image | [docs/docker-nginx.md](docs/docker-nginx.md#docker-build-nginx) |
| `aws-ecs-deploy` | `aws/ecs/deploy.mjs` | Register a new AWS ECS task definition revision and update the service | [docs/aws-ecs-deploy.md](docs/aws-ecs-deploy.md) |
| `release` | `release.mjs` | Bump semantic version (`meta.json`, `package.json`, or git tag) and tag the release | [docs/release.md](docs/release.md) |

For [Telegram forum topics](docs/telegram-notify.md#forum-topics), set `TELEGRAM_THREAD_MAP` alongside `TELEGRAM_CHAT_ID`, for example `production:11,test:22,type.package:33`. Override the destination with `--thread-id=<id>` or `TELEGRAM_THREAD_ID`.

## Telegram migration for 6.0.0

A package release now starts with `✅ release-utils v5.2.0`. The whole commit message is expandable. Update saved searches from `#horat1us_oss_release_utils` to `#horat1us_oss` and `#release_utils`. Parsers should read the status from the classification line, for example `#success · #package · #production · #staged`.

CodeBuild prefers `REPO_NAME` over the build project. Set `--organization` / `RELEASE_ORGANIZATION` and `--project` / `RELEASE_PROJECT` to customize the display without changing repository links. Preview the [new format](docs/telegram-notify.md#message-format) in CI before upgrading consumers.

```bash
telegram-notify-deploy --dry-run --release-type=package --environment=production --organization=Studio
```

## Testing

```bash
npm test
```

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
