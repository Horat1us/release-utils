# Docker Nginx (`docker-build-nginx`)

Build and push static/SPA Docker images based on `docker.io/bobra/nginx`.

> **Deprecated.** `docker-build-nginx` prints a warning and will be removed in 7.0.0. Use a `Dockerfile` with [`docker-build`](docker-build.md): see [Migrating to `docker-build`](#migrating-to-docker-build).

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
| `NGINX_STATIC_CONF` | No | — | Path to your own `static.conf`, installed as `/etc/nginx/static.conf`; cannot be combined with `NGINX_BASE_PATH` |
| `NGINX_BASE_IMAGE` | No | `docker.io/bobra/nginx:1.31.4.4@sha256:66ae…` (see below) | Base image for the build |
| `CONTAINER_NAME` | No | `nginx` | Container `name` written to `imagedefinitions.json` |
| `DOCKER_LOGIN`, `DOCKER_PASSWORD` | No | — | When both are non-empty, runs `docker login --username "$DOCKER_LOGIN" --password-stdin` (Docker Hub) before the build; the password goes through stdin only |

### Behavior & Notes

- **Registry & tagging:**
  - When `CODEBUILD_BUILD_ID` is non-empty: resolves the AWS account ID via `aws sts get-caller-identity`, logs in with `aws ecr get-login-password`, and builds/pushes `<account>.dkr.ecr.<region>.amazonaws.com/<IMAGE_REPOSITORY>:<IMAGE_TAG>`.
  - Otherwise: builds and pushes `docker.io/<IMAGE_REPOSITORY>:<IMAGE_TAG>`.
- **Validation:** `fallback_file` and `NGINX_BASE_PATH` may contain only `A-Z a-z 0-9 . _ / -`, because they are written into `sed` and `printf` in the generated Dockerfile. Invalid values, a missing `NGINX_STATIC_CONF` file, or `NGINX_STATIC_CONF` together with `NGINX_BASE_PATH` exit `1` before any `aws` or `docker` call.
- **Base image & digest pinning:** By default uses `docker.io/bobra/nginx:1.31.4.4@sha256:66aef2a3ddd4028eaa78fa333ca384943a99e92aa43c0e8eeffc3e8aa483afea`, pinned by its multi-arch (`linux/amd64`, `linux/arm64`) index digest so a re-pushed tag cannot alter builds. When bumping the tag, fetch the new top-level index digest with:
  ```bash
  docker buildx imagetools inspect docker.io/bobra/nginx:<tag>
  ```
  `NGINX_BASE_IMAGE` replaces it, e.g. to try a new nginx image before a package release.
- **Root-serve mode** (`NGINX_BASE_PATH` unset or empty after stripping a trailing `/`): switches `/etc/nginx/nginx.conf` from `php.conf` to `static.conf` and replaces `/index.html` with `/<fallback_file>` in the base image's `/etc/nginx/static.conf`.
- **Subdirectory mode** (`NGINX_BASE_PATH` non-empty after stripping a trailing `/`, e.g. `/app` or `/app/` -> `_BASE=/app`): overwrites `/etc/nginx/static.conf` (included inside the base image's existing `server {}` block) with:
  - `include /etc/nginx/mime.types;` and `default_type application/octet-stream;`
  - `location = ${_BASE}`: serves `/${FALLBACK_FILE}` directly from `/static` (`try_files /${FALLBACK_FILE} =404;`) with `Cache-Control: "no-cache"`
  - `location = ${_BASE}/${FALLBACK_FILE}`: serves `/static/${FALLBACK_FILE}` with `Cache-Control: "no-cache"`, also when it is the SPA fallback for another route; a stale fallback page would load hashed chunks that a new image no longer has
  - `location ~* ^${_BASE}/.+\.(map|log)$`: denies access (`deny all;`)
  - `location ~* ^${_BASE}/(.+\.html)$`: serves from `/static/$1` with `Cache-Control: "no-cache"`
  - `location ~* ^${_BASE}/(.+\.json)$`: serves from `/static/$1` with `Cache-Control: $json_cache_control` from the base image's `nginx.conf`, as root-serve mode does: `no-cache`, or `public, max-age=31536000, immutable` for a request with a `?v=` query. An `NGINX_BASE_IMAGE` must define that `map` (`docker.io/bobra/nginx` 1.31.4.2 and later do), or nginx does not start
  - `location ~* ^${_BASE}/(.+\.(jpg|jpeg|gif|png|webp|avif|ico|svg|css|js|woff|woff2|ttf|eot))$`: serves from `/static/$1` with `access_log off`, `expires 1y`, `Cache-Control: "public, immutable"`, `Vary: "Accept-Encoding"`, `gzip_static on`, and `brotli_static on`
  - `location ${_BASE}/`: serves `/static/` with SPA fallback `try_files $uri ${_BASE}/${FALLBACK_FILE};`
  - `client_max_body_size 1m;`
- **Custom config mode** (`NGINX_STATIC_CONF` set): copies the file into a temporary directory and passes it as the named build context `nginx-static-conf` (`--build-context`), so nothing is written into the caller's directories; the image gets it as `/etc/nginx/static.conf`, and `fallback_file` is not used. Named build contexts need BuildKit, the default builder since Docker Engine 23.0.
- **Output artifact:** Writes `imagedefinitions.json` in the current working directory with container name `CONTAINER_NAME` (default `nginx`):
  ```json
  [{"name":"<CONTAINER_NAME>","imageUri":"<registry>/<IMAGE_REPOSITORY>:<IMAGE_TAG>"}]
  ```
  Compatible with AWS CodePipeline and [`aws-ecs-deploy`](aws-ecs-deploy.md).
- Runs with `set -e` (no `-x` trace) during login, build, push, and artifact generation, so any failed step exits non-zero.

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

Build with your own nginx config:

```bash
NGINX_STATIC_CONF=nginx/static.conf docker-build-nginx dist
```

## Migrating to `docker-build`

`docker.io/bobra/nginx:<version>-static` serves `/static` with the same `static.conf` as root-serve mode, and its `static-fallback` script points the SPA fallback at another file. Commit a `Dockerfile` next to your build directory and build it with:

```bash
CONTAINER_NAME=nginx docker-build dist Dockerfile
```

`CONTAINER_NAME=nginx` keeps the container name in `imagedefinitions.json` (`docker-build` defaults to `app`). `IMAGE_REPOSITORY`, `IMAGE_TAG` and the registry work the same way. To pin the digest as this command does, use `bobra/nginx:1.31.4.4-static@sha256:2f0a4c3333c68ac1253731c20be986ca68a9e3a19ce9553fb7314137437f558d`.

| `docker-build-nginx` | `Dockerfile` |
|---|---|
| `docker-build-nginx dist` | `FROM bobra/nginx:1.31.4.4-static`<br>`COPY . /static/` |
| `docker-build-nginx dist 404.html` | the same, plus `RUN static-fallback /404.html` |
| `NGINX_BASE_PATH=/cabinet docker-build-nginx dist` | `FROM bobra/nginx:1.31.4.4-static`<br>`COPY . /static/cabinet/`<br>`RUN static-fallback /cabinet/index.html` |
| `NGINX_STATIC_CONF=nginx/static.conf docker-build-nginx dist` | `FROM bobra/nginx:1.31.4.4-static`<br>`COPY dist/ /static/`<br>`COPY nginx/static.conf /etc/nginx/static.conf`<br>built with `docker-build . Dockerfile`, with `node_modules` in `.dockerignore` |

With a base path, the image serves the files under `/cabinet/` with the same caching as root-serve mode. Unlike `NGINX_BASE_PATH`, `/cabinet` redirects to `/cabinet/`, and other paths also get the fallback page.
