# Docker Build (`docker-build`)

Builds and pushes a Docker image using the project's own `Dockerfile`, auto-detecting AWS CodeBuild (Amazon ECR) vs. Docker Hub, and writes `imagedefinitions.json`. It can push a `:latest` tag too, skip an image the registry already has, or only check for it.

## Usage

```bash
docker-build [--check-only] [directory] [dockerfile]

# Direct script path
./docker/build.sh [--check-only] [directory] [dockerfile]
```

**Requirements:** `bash`, `docker`, `jq`, and `aws` CLI (when `CODEBUILD_BUILD_ID` is set).

## Arguments

| Position | Name | Default | Description |
|---|---|---|---|
| `$1` | `directory` | `$(pwd)` | Docker build context directory |
| `$2` | `dockerfile` | `<directory>/Dockerfile` | Path to the `Dockerfile` |

`--check-only`, anywhere in the arguments, logs in and checks whether `<DOCKER_IMAGE>` is in the registry: exit `0` if it is, `1` if it is not. It builds, pushes and writes nothing.

## Environment Variables

All defaults below use `${VAR-default}` expansion (applied when the variable is unset).

| Variable | Default | Description |
|---|---|---|
| `IMAGE_REPOSITORY` | `.name` of `./package.json`, else of `./meta.json`, else `basename $(pwd)`, stripped to `[a-z/]` (e.g. `@horat1us/release-utils` → `horatus/releaseutils`) | Image repository name; explicit values (e.g. `my-org/api`) are used as-is (only the computed default runs through `sed 's/[^a-z\/]//g'`, dropping `@`, digits, `-`, etc.) |
| `IMAGE_TAG` | `IMAGE_TAG_SOURCE` when set, else:<br>CodeBuild: `CODEBUILD_BUILD_NUMBER` (or `latest`)<br>Non-CodeBuild: `.version` of `./package.json`, else of `./meta.json` | Image tag |
| `IMAGE_TAG_GIT_SHA` | *(unset)* | `1`: append `-<full SHA of the checked-out commit>` to a generated `IMAGE_TAG` (from `IMAGE_TAG_SOURCE`, the version files or the CodeBuild build number), e.g. `1.2.3-<sha>`. An explicit `IMAGE_TAG` is used as is. See **Commit tags** under [Behavior & Notes](#behavior--notes) |
| `IMAGE_TAG_SOURCE` | *(unset)* | `package.json` or `meta.json`: take `IMAGE_TAG` from that file's `.version`, in CodeBuild too. Exits `1` on any other value, or when the file or its `.version` is missing. An explicit `IMAGE_TAG` wins |
| `DOCKER_PUSH_LATEST` | *(unset)* | `1`: after pushing `<DOCKER_IMAGE>`, also tag and push `<registry>/<IMAGE_REPOSITORY>:latest`. `imagedefinitions.json` keeps the versioned image |
| `DOCKER_SKIP_IF_EXISTS` | *(unset)* | `1`: when the registry already has `<DOCKER_IMAGE>`, skip the build and every push and still write `imagedefinitions.json` |
| `CONTAINER_NAME` | `app` | Container `name` written to `imagedefinitions.json` |
| `DOCKER_LOGIN`, `DOCKER_PASSWORD` | *(unset)* | When both are non-empty, runs `docker login --username "$DOCKER_LOGIN" --password-stdin` (Docker Hub) before the build; the password goes through stdin only |
| `DOCKER_BUILD_SECRETS` | *(unset)* | Whitespace-separated environment variable names passed to BuildKit as `--secret id=NAME,env=NAME`. Required only when building. |
| `DOCKER_BUILD_ARGS` | *(unset)* | Whitespace-separated list of variable names forwarded to `docker build` as `--build-arg <NAME>` |
| `CODEBUILD_BUILD_ID` | *(unset)* | When non-empty, enables AWS CodeBuild / Amazon ECR mode |
| `AWS_DEFAULT_REGION` | `eu-central-1` | AWS region for ECR registry URI and `aws ecr get-login-password` (CodeBuild mode only) |
| `CODEBUILD_BUILD_NUMBER` | `latest` *(fallback)* | Default `IMAGE_TAG` when `CODEBUILD_BUILD_ID` is set and `IMAGE_TAG` is unset |

## Behavior & Notes

- **Uses the project's `Dockerfile`:** Runs `docker build -t <DOCKER_IMAGE> --rm --compress -f <dockerfile> ... <directory>` and then `docker push <DOCKER_IMAGE>`, where `<DOCKER_IMAGE>` is `<registry>/<IMAGE_REPOSITORY>:<IMAGE_TAG>`.
- **Registry auto-detection:**
  - **CodeBuild (`CODEBUILD_BUILD_ID` non-empty):** Resolves the AWS account ID via `aws sts get-caller-identity`, sets the registry to `<account>.dkr.ecr.<region>.amazonaws.com`, authenticates Docker with `aws ecr get-login-password | docker login --username AWS --password-stdin`, and defaults `IMAGE_TAG` to `CODEBUILD_BUILD_NUMBER` (or `latest`).
  - **Non-CodeBuild:** Sets the registry to `docker.io` (requires a Docker login for `docker push`: an existing one, or `DOCKER_LOGIN` / `DOCKER_PASSWORD`) and defaults `IMAGE_TAG` to `.version` from `./package.json`.
- Use `DOCKER_BUILD_ARGS` for public values such as `IMAGE_TAG`. Build arguments can appear in image history or provenance. Use `DOCKER_BUILD_SECRETS` for credentials.
- **Existing images:** `DOCKER_SKIP_IF_EXISTS=1` and `--check-only` run `docker manifest inspect <DOCKER_IMAGE>` after logging in. Any failure of that command counts as "not found", an authentication or network error included, so the worst case is a rebuild. The check only helps when the tag names the content: with the default CodeBuild tag (the build number) every build has a new tag, so set `IMAGE_TAG` or `IMAGE_TAG_SOURCE`.
- **Commit tags:** with `IMAGE_TAG_GIT_SHA=1` and no explicit `IMAGE_TAG`, the script runs `git rev-parse HEAD` in the current directory once, before any `aws` or `docker` call, so a detached `HEAD` works. Without a commit (no repository, or a source without `.git`, such as some CodePipeline artifacts) it exits `1` and touches no registry. The tag is `<generated tag>-<sha>`, or the SHA alone when there is no generated tag. The check of `--check-only` and `DOCKER_SKIP_IF_EXISTS`, the build, the push, `imagedefinitions.json` and a forwarded `IMAGE_TAG` build arg all use that tag; `:latest` stays `:latest`. Two commits with one version then get two images, and a retry of the same commit reuses its own. Files such as `meta.json` are not changed.
- **`:latest`:** a skipped build leaves `:latest` where it was. A repository with tag immutability (Amazon ECR) rejects the second push of `:latest`, so use `DOCKER_PUSH_LATEST=1` only with mutable tags. When `IMAGE_TAG` is `latest`, it is pushed once.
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

A CodeBuild project tagged from `meta.json` that installs dependencies only for a new version, pushes `:latest` and always leaves `imagedefinitions.json` for the deploy (add `IMAGE_TAG_GIT_SHA=1` to rebuild for every new commit of the same version):

```bash
export IMAGE_TAG_SOURCE=meta.json DOCKER_SKIP_IF_EXISTS=1 DOCKER_PUSH_LATEST=1
docker-build --check-only || composer install --no-dev
docker-build
```

## Build secrets

Supply `NPM_TOKEN` through the CI secret store. Keep credential files out of the build context with `.dockerignore`. The Docker CLI reads each secret from its environment. The build receives the token only during instructions that mount it.

```bash
DOCKER_BUILD_SECRETS=NPM_TOKEN DOCKER_BUILD_ARGS=IMAGE_TAG docker-build
```

With a checked-in npm configuration containing the literal placeholder `${NPM_TOKEN}`, use [BuildKit secret mounts](https://docs.docker.com/build/building/secrets/) in each stage that installs private packages. The `env` mount option requires Dockerfile frontend 1.10 or later.

```dockerfile
# syntax=docker/dockerfile:1
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=bind,source=npmrc,target=/app/.npmrc \
    --mount=type=secret,id=NPM_TOKEN,env=NPM_TOKEN,required=true \
    npm ci --no-audit
```

Use only trusted build instructions and install scripts. A process with access to the mount can still print or save its value. Missing or empty secrets, invalid names and names also listed in `DOCKER_BUILD_ARGS` fail before the build. Image checks and reuse skip secret resolution. A credential change alone does not invalidate cached layers.
