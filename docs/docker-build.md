# Docker Build (`docker-build`)

Builds and pushes a Docker image using the project's own `Dockerfile`, auto-detecting AWS CodeBuild (Amazon ECR) vs. Docker Hub, and writes `imagedefinitions.json`.

## Usage

```bash
docker-build [directory] [dockerfile]

# Direct script path
./docker/build.sh [directory] [dockerfile]
```

**Requirements:** `bash`, `docker`, `jq`, and `aws` CLI (when `CODEBUILD_BUILD_ID` is set).

## Arguments

| Position | Name | Default | Description |
|---|---|---|---|
| `$1` | `directory` | `$(pwd)` | Docker build context directory |
| `$2` | `dockerfile` | `<directory>/Dockerfile` | Path to the `Dockerfile` |

## Environment Variables

All defaults below use `${VAR-default}` expansion (applied when the variable is unset).

| Variable | Default | Description |
|---|---|---|
| `IMAGE_REPOSITORY` | `package.json` `.name` or `basename $(pwd)`, stripped to `[a-z/]` (e.g. `@horat1us/release-utils` → `horatus/releaseutils`) | Image repository name; explicit values (e.g. `my-org/api`) are used as-is (only the computed default runs through `sed 's/[^a-z\/]//g'`, dropping `@`, digits, `-`, etc.) |
| `IMAGE_TAG` | CodeBuild: `CODEBUILD_BUILD_NUMBER` (or `latest`)<br>Non-CodeBuild: `jq -r '.version' ./package.json` | Image tag |
| `CONTAINER_NAME` | `app` | Container `name` written to `imagedefinitions.json` |
| `DOCKER_LOGIN`, `DOCKER_PASSWORD` | *(unset)* | When both are non-empty, runs `docker login --username "$DOCKER_LOGIN" --password-stdin` (Docker Hub) before the build; the password goes through stdin only |
| `DOCKER_BUILD_ARGS` | *(unset)* | Whitespace-separated list of variable names forwarded to `docker build` as `--build-arg <NAME>` |
| `CODEBUILD_BUILD_ID` | *(unset)* | When non-empty, enables AWS CodeBuild / Amazon ECR mode |
| `AWS_DEFAULT_REGION` | `eu-central-1` | AWS region for ECR registry URI and `aws ecr get-login-password` (CodeBuild mode only) |
| `CODEBUILD_BUILD_NUMBER` | `latest` *(fallback)* | Default `IMAGE_TAG` when `CODEBUILD_BUILD_ID` is set and `IMAGE_TAG` is unset |

## Behavior & Notes

- **Uses the project's `Dockerfile`:** Runs `docker build -t <DOCKER_IMAGE> --rm --compress -f <dockerfile> ... <directory>` and then `docker push <DOCKER_IMAGE>`, where `<DOCKER_IMAGE>` is `<registry>/<IMAGE_REPOSITORY>:<IMAGE_TAG>`.
- **Registry auto-detection:**
  - **CodeBuild (`CODEBUILD_BUILD_ID` non-empty):** Resolves the AWS account ID via `aws sts get-caller-identity`, sets the registry to `<account>.dkr.ecr.<region>.amazonaws.com`, authenticates Docker with `aws ecr get-login-password | docker login --username AWS --password-stdin`, and defaults `IMAGE_TAG` to `CODEBUILD_BUILD_NUMBER` (or `latest`).
  - **Non-CodeBuild:** Sets the registry to `docker.io` (requires a Docker login for `docker push`: an existing one, or `DOCKER_LOGIN` / `DOCKER_PASSWORD`) and defaults `IMAGE_TAG` to `.version` from `./package.json`.
- **Safe `DOCKER_BUILD_ARGS` forwarding:** Each name in `DOCKER_BUILD_ARGS` is exported if set in the shell (including script-computed variables like `IMAGE_TAG`) and passed as `--build-arg "$ARG"` without `=value`. Docker reads the value from the process environment, keeping secret values out of CLI arguments and build logs.
- **`imagedefinitions.json` output:** Writes `./imagedefinitions.json` in the current working directory for [aws-ecs-deploy](aws-ecs-deploy.md) or AWS CodeDeploy:
  ```json
  [{"name":"<CONTAINER_NAME>","imageUri":"<DOCKER_IMAGE>"}]
  ```
- **Error handling:** Runs with `set -e` for ECR authentication, Docker Hub login, image build, push, and output generation, exiting non-zero on the first failing command.

## Examples

Default build using the current directory and `./Dockerfile`:

```bash
docker-build
```

Custom build context directory and `Dockerfile` path:

```bash
IMAGE_REPOSITORY=my-org/api IMAGE_TAG=1.2.3 CONTAINER_NAME=api \
  docker-build ./services/api ./services/api/Dockerfile.prod
```

Forwarding secret and computed build args without exposing values in CLI arguments:

```bash
NPM_TOKEN=secret-token \
DOCKER_BUILD_ARGS="NPM_TOKEN IMAGE_TAG" \
  docker-build
```
