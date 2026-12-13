# Docker Nginx (`docker-build-nginx`, `docker-start-nginx`, `docker-stop-nginx`)

Build, push, and locally run static/SPA Docker images based on `docker.io/bobra/nginx`.

## `docker-build-nginx`

Builds an nginx image serving static files from a directory, pushes it to AWS ECR (in CodeBuild) or Docker Hub (locally), and writes `imagedefinitions.json`.

### Usage

```bash
docker-build-nginx [directory] [fallback_file]

# Direct script path
./docker/nginx/build.sh [directory] [fallback_file]
```

**Requirements:** `bash`, `docker`, `jq` (optional if `IMAGE_REPOSITORY` and `IMAGE_TAG` are set), and `aws` CLI (when `CODEBUILD_BUILD_ID` is set).

### Arguments

| Position | Name | Required | Default | Description |
|---|---|---|---|---|
| `$1` | `directory` | No | `$(pwd)` | Build context directory copied into `/static/` |
| `$2` | `fallback_file` | No | `index.html` | Fallback file inside `/static/` used for SPA routing |

### Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `IMAGE_REPOSITORY` | No | `.name` from `package.json` (fallback: `basename $(pwd)`), stripped to `[a-z/]` (e.g. `@horat1us/release-utils` → `horatus/releaseutils`) | Target image repository name; explicit values (e.g. `my-org/web`) are used as-is |
| `IMAGE_TAG` | No | In CodeBuild: `CODEBUILD_BUILD_NUMBER` (fallback: `latest`); locally: `.version` from `./package.json` | Target image tag |
| `CODEBUILD_BUILD_ID` | No | — | When non-empty, enables AWS ECR mode (resolves account via STS and runs `docker login` to ECR) |
| `CODEBUILD_BUILD_NUMBER` | No | `latest` | Default `IMAGE_TAG` in CodeBuild mode when `IMAGE_TAG` is unset |
| `AWS_DEFAULT_REGION` | No | `eu-central-1` | AWS region used for ECR registry host and login in CodeBuild mode |
| `NGINX_BASE_PATH` | No | — | URL path prefix (e.g. `/app`) for subdirectory hosting; unset or `/` uses root-serve mode |

### Behavior & Notes

- **Registry & tagging:**
  - When `CODEBUILD_BUILD_ID` is non-empty: resolves the AWS account ID via `aws sts get-caller-identity`, logs in with `aws ecr get-login-password`, and builds/pushes `<account>.dkr.ecr.<region>.amazonaws.com/<IMAGE_REPOSITORY>:<IMAGE_TAG>`.
  - Otherwise: builds and pushes `docker.io/<IMAGE_REPOSITORY>:<IMAGE_TAG>`.
- **Base image & digest pinning:** Uses `docker.io/bobra/nginx:1.31.4.4@sha256:66aef2a3ddd4028eaa78fa333ca384943a99e92aa43c0e8eeffc3e8aa483afea`, pinned by its multi-arch (`linux/amd64`, `linux/arm64`) index digest so a re-pushed tag cannot alter builds. When bumping the tag, fetch the new top-level index digest with:
  ```bash
  docker buildx imagetools inspect docker.io/bobra/nginx:<tag>
  ```
- **Root-serve mode** (`NGINX_BASE_PATH` unset or empty after stripping a trailing `/`): switches `/etc/nginx/nginx.conf` from `php.conf` to `static.conf` and replaces `/index.html` with `/<fallback_file>` in the base image's `/etc/nginx/static.conf`.
- **Subdirectory mode** (`NGINX_BASE_PATH` non-empty after stripping a trailing `/`, e.g. `/app` or `/app/` -> `_BASE=/app`): overwrites `/etc/nginx/static.conf` (included inside the base image's existing `server {}` block) with:
  - `include /etc/nginx/mime.types;` and `default_type application/octet-stream;`
  - `location = ${_BASE}`: serves `/${FALLBACK_FILE}` directly from `/static` (`try_files /${FALLBACK_FILE} =404;`)
  - `location ~* ^${_BASE}/.+\.(map|log)$`: denies access (`deny all;`)
  - `location ~* ^${_BASE}/(.+\.(jpg|jpeg|gif|png|webp|avif|ico|svg|css|js|woff|woff2|ttf|eot))$`: serves from `/static/$1` with `access_log off`, `expires 1y`, `Cache-Control: "public, immutable"`, `Vary: "Accept-Encoding"`, `gzip_static on`, and `brotli_static on`
  - `location ${_BASE}/`: serves `/static/` with SPA fallback `try_files $uri ${_BASE}/${FALLBACK_FILE};`
  - `client_max_body_size 1m;`
- **Output artifact:** Writes `imagedefinitions.json` in the current working directory with fixed container name `"nginx"`:
  ```json
  [{"name":"nginx","imageUri":"<registry>/<IMAGE_REPOSITORY>:<IMAGE_TAG>"}]
  ```
  Compatible with AWS CodePipeline and [`aws-ecs-deploy`](aws-ecs-deploy.md).
- Runs with `set -ex` during build, push, and artifact generation, so any failed step exits non-zero.

### Examples

Build and push `./dist` in root-serve mode:

```bash
docker-build-nginx dist
```

Build with a custom SPA fallback file:

```bash
docker-build-nginx dist app.html
```

Build for subdirectory hosting under `/cabinet`:

```bash
NGINX_BASE_PATH=/cabinet docker-build-nginx build
```

## `docker-start-nginx`

Builds a local nginx image from a static directory and starts it in the background on port `6543`.

### Usage

```bash
docker-start-nginx [directory]

# Direct script path
./docker/nginx/start.sh [directory]
```

**Requirements:** `bash`, `docker`, `jq` (optional if `IMAGE_REPOSITORY` and `IMAGE_TAG` are set).

### Arguments

| Position | Name | Required | Default | Description |
|---|---|---|---|---|
| `$1` | `directory` | No | `$(pwd)` | Build context directory copied into `/static/` |

### Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `IMAGE_REPOSITORY` | No | `.name` from `package.json` (fallback: `basename $(pwd)`), stripped to `[a-z/]` (dropping `@`, digits, `-`, etc.) | Local image name and container `--name`; both default and explicit values are then stripped to `[a-zA-Z0-9_.]` |
| `IMAGE_TAG` | No | `.version` from `./package.json` (fallback: `test` when `jq` exits non-zero) | Local image tag |

### Behavior & Notes

- Uses the same digest-pinned `docker.io/bobra/nginx:1.31.4.4` base image as `docker-build-nginx`, copies `[directory]` into `/static/`, and switches `/etc/nginx/nginx.conf` from `php.conf` to `static.conf`.
- Does not push the image and does not support `fallback_file` or `NGINX_BASE_PATH`.
- Always strips characters outside `[a-zA-Z0-9_.]` from `IMAGE_REPOSITORY` (including `/` and `-`), then tags the image `<IMAGE_REPOSITORY>:<IMAGE_TAG>` and runs:
  ```bash
  docker run -d -p 6543:80 --name "$IMAGE_REPOSITORY" "$IMAGE_REPOSITORY:$IMAGE_TAG"
  ```
- Runs with `set -ex`; fails if a container with the same name already exists (stop it first with [`docker-stop-nginx`](#docker-stop-nginx)).

### Examples

Build and serve `./build` at `http://localhost:6543`:

```bash
docker-start-nginx build
```

Override the container/image name and tag:

```bash
IMAGE_REPOSITORY=my_preview IMAGE_TAG=dev docker-start-nginx dist
```

## `docker-stop-nginx`

Stops and removes the local nginx container started by `docker-start-nginx`.

### Usage

```bash
docker-stop-nginx

# Direct script path
./docker/nginx/stop.sh
```

**Requirements:** `bash`, `docker`, `jq` (optional if `IMAGE_REPOSITORY` is set).

### Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `IMAGE_REPOSITORY` | No | `.name` from `package.json` (fallback: `basename $(pwd)`), stripped to `[a-z/]` (dropping `@`, digits, `-`, etc.) | Container name to remove; both default and explicit values are then stripped to `[a-zA-Z0-9_.]` as in `docker-start-nginx` |

### Behavior & Notes

- Computes the same sanitized `IMAGE_REPOSITORY` as `docker-start-nginx` and runs `docker rm -f "$IMAGE_REPOSITORY"`.
- Runs with `set -ex`; `docker rm -f` succeeds (exits `0`) even if no container with that name exists (Docker 23+).

### Examples

Stop and remove the container for the current project:

```bash
docker-stop-nginx
```

Stop a container started with a custom `IMAGE_REPOSITORY`:

```bash
IMAGE_REPOSITORY=my_preview docker-stop-nginx
```
