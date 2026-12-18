# @horat1us/release-utils

CLI utilities for building Docker images, deploying to AWS ECS, exporting AWS CodeBuild Git metadata, sending deploy notifications, and bumping release versions.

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
| `commit-format` | `changes/check-title.mjs` | Check a pull request title | [docs/commit-format.md](docs/commit-format.md) |
| `release-changes` | `changes/index.mjs` | List changes since a release tag or commit | [docs/release-changes.md](docs/release-changes.md) |
| `telegram-notify-deploy` | `notify/index.mjs` | Send build and deploy status notifications to Telegram | [docs/telegram-notify.md](docs/telegram-notify.md) |
| `codebuild-export-git-env` | `aws/codebuild/export-git-env.mjs` | Export allowlisted Git and AWS CodeBuild metadata as JSON | [docs/codebuild-export-git-env.md](docs/codebuild-export-git-env.md) |
| `export-json-env` | `env/export-json.mjs` | Export the top-level fields of a JSON file such as `meta.json` as environment variables | [docs/export-json-env.md](docs/export-json-env.md) |
| `docker-build` | `docker/build.sh` | Build and push a Docker image using the project's `Dockerfile` | [docs/docker-build.md](docs/docker-build.md) |
| `aws-ecs-deploy` | `aws/ecs/deploy.mjs` | Register a new AWS ECS task definition revision and update the service | [docs/aws-ecs-deploy.md](docs/aws-ecs-deploy.md) |
| `release` | `release.mjs` | Bump semantic version (`meta.json`, `package.json`, or git tag) and tag the release | [docs/release.md](docs/release.md) |

## Entry points

| Import | Provides |
|---|---|
| `@horat1us/release-utils/aws/ecr-protect-images` | Lambda `handler(event)` protects running and rollback images in ECR. See [settings and repository setup](docs/aws-ecr-protect-images.md). |
| `@horat1us/release-utils/changes` | [`parseSubject(subject)`](docs/commit-format.md#parser) |
| `@horat1us/release-utils/notify` | `sendDeployNotice(deployment, options)` and `sendAlarmNotice(alarm, options)`, see [docs/telegram-notify.md](docs/telegram-notify.md#api) |
| `@horat1us/release-utils/notify/aws-cloudwatch` | `handler(event)` for CloudWatch alarm state changes. See [settings and EventBridge rule](docs/aws-cloudwatch-notify.md). |
| `@horat1us/release-utils/notify/aws-codepipeline` | `handler(event)`, an AWS Lambda handler for CodePipeline execution events, see [docs/aws-codepipeline-notify.md](docs/aws-codepipeline-notify.md) |
| `@horat1us/release-utils/package.json` | The package manifest |

Other files are not importable; the commands above are run as bins.

## Testing

```bash
npm test
```

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
