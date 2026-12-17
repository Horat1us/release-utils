#!/usr/bin/env bash

# --check-only: log in, then exit 0 if the image exists in the registry and 1 if it does not
CHECK_ONLY=
POSITIONAL=()
for ARG in "$@"; do
    if [[ $ARG == --check-only ]]; then CHECK_ONLY=1; else POSITIONAL+=("$ARG"); fi
done
set -- "${POSITIONAL[@]}"

IMAGE_REPOSITORY=${IMAGE_REPOSITORY-$( (jq '.name' package.json 2>/dev/null || jq -e '.name // empty' meta.json 2>/dev/null || basename "$(pwd)") | sed 's/[^a-z\/]//g')}
CONTAINER_NAME=${CONTAINER_NAME-"app"}

# Parse arguments
# $1 = build context directory (default: current directory)
# $2 = Dockerfile path (default: Dockerfile in build context)
BUILD_CONTEXT=${1-$(pwd)}
DOCKERFILE=${2-"${BUILD_CONTEXT}/Dockerfile"}

if [[ -z ${IMAGE_TAG+x} && -n $IMAGE_TAG_SOURCE ]]; then
    if [[ $IMAGE_TAG_SOURCE != package.json && $IMAGE_TAG_SOURCE != meta.json ]]; then
        echo "IMAGE_TAG_SOURCE must be package.json or meta.json, got: ${IMAGE_TAG_SOURCE}" >&2
        exit 1
    fi
    IMAGE_TAG=$(jq -er '.version' "./${IMAGE_TAG_SOURCE}") || {
        echo "No .version in ./${IMAGE_TAG_SOURCE}" >&2
        exit 1
    }
fi

if [[ -n $CODEBUILD_BUILD_ID ]]; then
    set -e;

    AWS_ACCOUNT_ID=$(aws sts get-caller-identity --query "Account" --output text)
    DOCKER_REGISTRY=$AWS_ACCOUNT_ID.dkr.ecr.${AWS_DEFAULT_REGION-"eu-central-1"}.amazonaws.com
    echo Registry: $DOCKER_REGISTRY

    aws ecr get-login-password \
        --region ${AWS_DEFAULT_REGION-"eu-central-1"} \
    | docker login \
        --username AWS \
        --password-stdin $AWS_ACCOUNT_ID.dkr.ecr.${AWS_DEFAULT_REGION-"eu-central-1"}.amazonaws.com

    IMAGE_TAG=${IMAGE_TAG-${CODEBUILD_BUILD_NUMBER-latest}}
else
    DOCKER_REGISTRY=docker.io
    IMAGE_TAG=${IMAGE_TAG-$(jq -r '.version' ./package.json 2>/dev/null || jq -er '.version // empty' ./meta.json 2>/dev/null)}
fi;

set -e;

if [[ -n $DOCKER_LOGIN && -n $DOCKER_PASSWORD ]]; then
    printf '%s' "$DOCKER_PASSWORD" | docker login --username "$DOCKER_LOGIN" --password-stdin
fi

BUILD_ARGS=()
for ARG in $DOCKER_BUILD_ARGS; do
    [[ -n ${!ARG+x} ]] && export "$ARG"
    BUILD_ARGS+=(--build-arg "$ARG")
done

DOCKER_IMAGE="${DOCKER_REGISTRY}/${IMAGE_REPOSITORY}:${IMAGE_TAG}"

IMAGE_EXISTS=
if [[ -n $CHECK_ONLY || $DOCKER_SKIP_IF_EXISTS == 1 ]]; then
    if docker manifest inspect "$DOCKER_IMAGE" > /dev/null; then
        IMAGE_EXISTS=1
        echo "Image exists: ${DOCKER_IMAGE}"
    else
        echo "Image not found: ${DOCKER_IMAGE}"
    fi
fi

if [[ -n $CHECK_ONLY ]]; then
    if [[ -n $IMAGE_EXISTS ]]; then exit 0; fi
    exit 1
fi

if [[ -n $IMAGE_EXISTS ]]; then
    echo "Skipping build and push of ${DOCKER_IMAGE}"
else
    echo "Building ${DOCKER_IMAGE}"
    docker build -t "$DOCKER_IMAGE" --rm --compress -f "$DOCKERFILE" "${BUILD_ARGS[@]}" "$BUILD_CONTEXT"
    echo "Pushing ${DOCKER_IMAGE}"
    docker push "$DOCKER_IMAGE"

    if [[ $DOCKER_PUSH_LATEST == 1 && $IMAGE_TAG != latest ]]; then
        LATEST_IMAGE="${DOCKER_REGISTRY}/${IMAGE_REPOSITORY}:latest"
        docker tag "$DOCKER_IMAGE" "$LATEST_IMAGE"
        echo "Pushing ${LATEST_IMAGE}"
        docker push "$LATEST_IMAGE"
    fi
fi
printf '[{"name":"%s","imageUri":"%s"}]' "$CONTAINER_NAME" "$DOCKER_IMAGE" > imagedefinitions.json
