#!/bin/bash
# Builds the sealed image and prints its fingerprint (PCR0, PCR1, PCR2). Run it on any arm64
# machine with Docker: the same code gives the same three numbers, and they must match what
# `Config.code` says on chain.
#   enclave/build.sh [--fresh]     --fresh ignores Docker's cache
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=$PWD/enclave/out
mkdir -p "$OUT"
FRESH=(); [ "${1:-}" = --fresh ] && FRESH=(--no-cache)
docker build -q --platform linux/arm64 -t weir-enclave-tools -f enclave/tools.Dockerfile enclave >/dev/null
# Every file gets the same date, or two builds would never match. Older Docker versions ignore that
# setting without a word (seen 2026-12-30), so the builder is pinned too.
docker buildx inspect weir-builder >/dev/null 2>&1 || docker buildx create --name weir-builder --driver docker-container \
  --driver-opt image=moby/buildkit:v0.27.1@sha256:1e110c71d389d6d24f67b9438e2f7b8da749a6ff407b22a1631e025c95599368 >/dev/null
SOURCE_DATE_EPOCH=0 docker buildx build --builder weir-builder ${FRESH[@]+"${FRESH[@]}"} --provenance=false --build-arg WEIR_BOT_ID="${WEIR_BOT_ID:-}" --build-arg WEIR_SITE="${WEIR_SITE:-}" --platform linux/arm64 -f enclave/Dockerfile \
  --output type=docker,name=weir-enclave:latest,rewrite-timestamp=true .
docker run --rm --platform linux/arm64 -v /var/run/docker.sock:/var/run/docker.sock -v "$OUT:/out" -e NITRO_CLI_ARTIFACTS=/tmp/artifacts \
  weir-enclave-tools nitro-cli build-enclave --docker-uri weir-enclave:latest --output-file /out/weir.eif | tee "$OUT/fingerprint.json"
