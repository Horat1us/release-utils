# CodeBuild Export Git Env (`codebuild-export-git-env`)

Exports allowlisted Git, AWS CodeBuild, and release metadata as a JSON object to stdout for downstream build artifacts such as `env.json` consumed by [telegram-notify-deploy](telegram-notify.md).

## Usage

```bash
# Installed package bin
codebuild-export-git-env > env.json

# Direct script path
./aws/codebuild/export-git-env.sh > env.json
```

**Requirements:** `bash`, `git`, `aws` CLI, `node` (plus standard POSIX `sed` and `awk` for detached `HEAD` branch resolution). No CLI arguments or flags are accepted.

## Derived Variables

All 13 variables below are computed and exported by the script, so they always appear in the JSON output (as empty strings if a lookup returns nothing, and as JSON strings even for `"true"` / `"false"`).

| Variable | Derivation |
| --- | --- |
| `CI` | Hardcoded `"true"` |
| `CODEBUILD` | Hardcoded `"true"` |
| `CODEBUILD_ACCOUNT_ID` | `aws sts get-caller-identity --query 'Account' --output text 2>/dev/null` |
| `CODEBUILD_GIT_BRANCH` | `git symbolic-ref HEAD --short 2>/dev/null`; detached `HEAD` fallback below |
| `CODEBUILD_GIT_MESSAGE` | `git log -1 --pretty=%B` |
| `CODEBUILD_GIT_AUTHOR` | `git log -1 --pretty=%an` |
| `CODEBUILD_GIT_AUTHOR_EMAIL` | `git log -1 --pretty=%ae` |
| `CODEBUILD_GIT_COMMIT` | `git log -1 --pretty=%H` |
| `CODEBUILD_GIT_SHORT_COMMIT` | `git log -1 --pretty=%h` |
| `CODEBUILD_GIT_TAG` | `git describe --tags --exact-match 2>/dev/null` |
| `CODEBUILD_PULL_REQUEST` | `"false"`, or `<suffix>` when `CODEBUILD_GIT_BRANCH` starts with `pr-` |
| `CODEBUILD_PROJECT` | `${CODEBUILD_BUILD_ID%:$CODEBUILD_LOG_PATH}` |
| `CODEBUILD_BUILD_URL` | `https://$AWS_DEFAULT_REGION.console.aws.amazon.com/codebuild/home?region=$AWS_DEFAULT_REGION#/builds/$CODEBUILD_BUILD_ID/view/new` |

## Pass-Through Variables

The 26 environment variables below are forwarded only when present in `process.env`. All other environment variables and secrets (such as `TELEGRAM_BOT_API_KEY`, `TELEGRAM_CHAT_ID`, `GITHUB_AUTH_TOKEN`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `DOCKER_PASSWORD`, `NPM_TOKEN`, `COMPOSER_AUTH`, and `CODEBUILD_SOURCE_REPO_URL`) are excluded.

| Group | Variables |
| --- | --- |
| CodeBuild metadata (9) | `CODEBUILD_BUILD_ID`, `CODEBUILD_BUILD_NUMBER`, `CODEBUILD_BUILD_SUCCEEDING`, `CODEBUILD_INITIATOR`, `CODEBUILD_LOG_PATH`, `CODEBUILD_RESOLVED_SOURCE_VERSION`, `CODEBUILD_SOURCE_VERSION`, `CODEBUILD_SRC_DIR`, `CODEBUILD_START_TIME` |
| CodeBuild webhook metadata (7) | `CODEBUILD_WEBHOOK_ACTOR_ACCOUNT_ID`, `CODEBUILD_WEBHOOK_BASE_REF`, `CODEBUILD_WEBHOOK_EVENT`, `CODEBUILD_WEBHOOK_HEAD_REF`, `CODEBUILD_WEBHOOK_MERGE_COMMIT`, `CODEBUILD_WEBHOOK_PREV_COMMIT`, `CODEBUILD_WEBHOOK_TRIGGER` |
| Region & release metadata (10) | `AWS_DEFAULT_REGION`, `AWS_REGION`, `RELEASE_TYPE`, `RELEASE_ENVIRONMENT`, `RELEASE_TAGS`, `RELEASE_PROJECT`, `RELEASE_URL`, `RELEASE_URL_STYLE`, `RELEASE_ACTOR`, `META_VERSION` |

## Behavior & Notes

- **Detached `HEAD` fallback:** When `git symbolic-ref HEAD --short` returns empty, `CODEBUILD_GIT_BRANCH` falls back to the first column of the second line of `git branch -a --contains HEAD` (`sed -n 2p | awk '{ printf $1 }'`) and strips a leading `remotes/origin/` prefix.
- **Pull request detection:** `CODEBUILD_PULL_REQUEST` defaults to `"false"`. If `CODEBUILD_GIT_BRANCH` matches `pr-*`, the `pr-` prefix is stripped (e.g., `pr-42` → `"42"`).
- **Allowlisted JSON output:** Output is printed as a single-line JSON object to stdout (`JSON.stringify`) containing only keys from the 38-key allowlist (13 derived + 25 pass-through). Typically redirected to `env.json` and included in CodeBuild artifacts for [telegram-notify-deploy](telegram-notify.md).
- **Non-fatal lookups:** `aws sts get-caller-identity` and `git describe --tags --exact-match` suppress stderr and yield `""` when unavailable (e.g., missing STS permissions or an untagged commit). The script does not set `set -e`, so it exits with `node`'s exit status (`0` on success).

## Example

```yaml
version: 0.2

phases:
  build:
    commands:
      - codebuild-export-git-env > env.json

artifacts:
  files:
    - env.json
```
