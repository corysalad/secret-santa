#!/bin/bash
set -euo pipefail

# Check if registry and tag arguments are provided
if [ -z "${1:-}" ] || [ -z "${2:-}" ]; then
  echo "Error: Registry and tag are required."
  echo "Usage: npm run docker -- <registry> <tag>"
  echo "Example: npm run docker -- registry:5000 1.0.0"
  exit 1
fi

REGISTRY="${1%/}"
TAG="$2"
IMAGE="secret-santa"

echo "Building ${IMAGE}:${TAG}..."
docker build -t "${IMAGE}:${TAG}" .

echo "Tagging as ${REGISTRY}/${IMAGE}:${TAG}..."
docker tag "${IMAGE}:${TAG}" "${REGISTRY}/${IMAGE}:${TAG}"

echo "Pushing ${REGISTRY}/${IMAGE}:${TAG}..."
docker push "${REGISTRY}/${IMAGE}:${TAG}"

echo "Image built and pushed successfully: ${REGISTRY}/${IMAGE}:${TAG}"
