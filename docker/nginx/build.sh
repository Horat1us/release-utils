#!/usr/bin/env bash

echo "Warning: docker-build-nginx is deprecated and will be removed in 7.0.0. Commit a Dockerfile FROM bobra/nginx:<version>-static and build it with CONTAINER_NAME=nginx docker-build <directory> Dockerfile: https://github.com/horat1us-oss/release-utils/blob/master/docs/docker-nginx.md#migrating-to-docker-build" >&2

IMAGE_REPOSITORY=${IMAGE_REPOSITORY-$( (jq '.name' package.json 2>/dev/null || basename "$(pwd)") | sed 's/[^a-z\/]//g')}
CONTAINER_NAME=${CONTAINER_NAME-"nginx"}
NGINX_BASE_IMAGE=${NGINX_BASE_IMAGE-"docker.io/bobra/nginx:1.31.4.4@sha256:66aef2a3ddd4028eaa78fa333ca384943a99e92aa43c0e8eeffc3e8aa483afea"}

# Parse arguments - keep backward compatibility
# $1 = build directory (default: current directory)
# $2 = fallback file (default: index.html)
FALLBACK_FILE=${2-"index.html"}

# Both values are written into sed and printf in the generated Dockerfile
SAFE_PATH='^[A-Za-z0-9._/-]*$'
if [[ ! $FALLBACK_FILE =~ $SAFE_PATH || ! $NGINX_BASE_PATH =~ $SAFE_PATH ]]; then
    echo "FALLBACK_FILE and NGINX_BASE_PATH may contain only A-Z a-z 0-9 . _ / -" >&2
    exit 1
fi
if [[ -n $NGINX_STATIC_CONF && -n $NGINX_BASE_PATH ]]; then
    echo "NGINX_STATIC_CONF and NGINX_BASE_PATH cannot be used together" >&2
    exit 1
fi
if [[ -n $NGINX_STATIC_CONF && ! -f $NGINX_STATIC_CONF ]]; then
    echo "NGINX_STATIC_CONF file not found: $NGINX_STATIC_CONF" >&2
    exit 1
fi

if [[ -n $CODEBUILD_BUILD_ID ]]; then
    set -e;

    AWS_ACCOUNT_ID=$(aws sts get-caller-identity --query "Account" --output text)
    DOCKER_REGISTRY=$AWS_ACCOUNT_ID.dkr.ecr.${AWS_DEFAULT_REGION-"eu-central-1"}.amazonaws.com
    echo "Registry: $DOCKER_REGISTRY"

    aws ecr get-login-password \
        --region "${AWS_DEFAULT_REGION-"eu-central-1"}" \
    | docker login \
        --username AWS \
        --password-stdin "$DOCKER_REGISTRY"

    IMAGE_TAG=${IMAGE_TAG-${CODEBUILD_BUILD_NUMBER-latest}}
else
    DOCKER_REGISTRY=docker.io
    IMAGE_TAG=${IMAGE_TAG-$(jq -r '.version' ./package.json 2>/dev/null)}
fi;

set -e;

if [[ -n $DOCKER_LOGIN && -n $DOCKER_PASSWORD ]]; then
    printf '%s' "$DOCKER_PASSWORD" | docker login --username "$DOCKER_LOGIN" --password-stdin
fi

# Strip trailing slash
_BASE="${NGINX_BASE_PATH%/}"

DOCKER_IMAGE="${DOCKER_REGISTRY}/${IMAGE_REPOSITORY}:${IMAGE_TAG}"

if [[ -n $NGINX_STATIC_CONF ]]; then
    # Custom config: passed as a named build context from a private temp dir,
    # so nothing is written into the caller's directories.
    CONF_DIR=$(mktemp -d)
    trap 'rm -rf "$CONF_DIR"' EXIT
    cp "$NGINX_STATIC_CONF" "$CONF_DIR/static.conf"
    docker build -t "$DOCKER_IMAGE" --rm --compress --build-context "nginx-static-conf=$CONF_DIR" -f- "${1-$(pwd)}" <<EOF
FROM ${NGINX_BASE_IMAGE}
COPY . /static/
COPY --from=nginx-static-conf static.conf /etc/nginx/static.conf
RUN sed -i 's/php.conf/static.conf/' /etc/nginx/nginx.conf
EOF
elif [[ -n $_BASE ]]; then
    # Subdirectory mode: write location directives for the given base path.
    # Notes:
    #   - static.conf is include-d inside the existing server{} block in nginx.conf,
    #     so it must NOT contain a server{} wrapper.
    docker build -t "$DOCKER_IMAGE" --rm --compress -f- "${1-$(pwd)}" <<EOF
FROM ${NGINX_BASE_IMAGE}
COPY . /static/
RUN sed -i 's/php.conf/static.conf/' /etc/nginx/nginx.conf && \
    printf 'include /etc/nginx/mime.types;\ndefault_type application/octet-stream;\n\nlocation = ${_BASE} {\n  root /static;\n  try_files /${FALLBACK_FILE} =404;\n  add_header Cache-Control "no-cache";\n}\n\nlocation = ${_BASE}/${FALLBACK_FILE} {\n  alias /static/${FALLBACK_FILE};\n  add_header Cache-Control "no-cache";\n  gzip_static on;\n  brotli_static on;\n}\n\nlocation ~* ^${_BASE}/.+\.(map|log)$ {\n  deny all;\n}\n\nlocation ~* ^${_BASE}/(.+\.html)$ {\n  alias /static/\$1;\n  add_header Cache-Control "no-cache";\n  gzip_static on;\n  brotli_static on;\n}\n\nlocation ~* ^${_BASE}/(.+\.json)$ {\n  alias /static/\$1;\n  access_log off;\n  add_header Cache-Control \$json_cache_control;\n  add_header Vary "Accept-Encoding";\n  gzip_static on;\n  brotli_static on;\n}\n\nlocation ~* ^${_BASE}/(.+\.(jpg|jpeg|gif|png|webp|avif|ico|svg|css|js|woff|woff2|ttf|eot))$ {\n  alias /static/\$1;\n  access_log off;\n  expires 1y;\n  add_header Cache-Control "public, immutable";\n  add_header Vary "Accept-Encoding";\n  gzip_static on;\n  brotli_static on;\n}\n\nlocation ${_BASE}/ {\n  alias /static/;\n  try_files \$uri ${_BASE}/${FALLBACK_FILE};\n}\n\nclient_max_body_size 1m;\n' > /etc/nginx/static.conf
EOF
else
    # Root-serve mode (default)
    docker build -t "$DOCKER_IMAGE" --rm --compress -f- "${1-$(pwd)}" <<EOF
FROM ${NGINX_BASE_IMAGE}
COPY . /static/
RUN sed -i 's/php.conf/static.conf/' /etc/nginx/nginx.conf && \
    sed -i "s|/index.html|/${FALLBACK_FILE}|g" /etc/nginx/static.conf
EOF
fi

docker push "$DOCKER_IMAGE"
printf '[{"name":"%s","imageUri":"%s"}]' "$CONTAINER_NAME" "$DOCKER_IMAGE" > imagedefinitions.json
