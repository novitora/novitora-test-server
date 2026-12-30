#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
# Usage: scripts/push-container.sh <version>
# Run by the last job of .github/workflows/release.yml. Puts the container whose files lie in dist/ on ghcr.io, under its
# number and as `latest`; a trial gets only its number. Says the image's `digest` in the job's outputs. It takes the login
# that GitHub gives this one job. Started again, it uploads only what is missing.
set -euo pipefail
version="${1:?usage: push-container.sh <version>}"
cd "$(dirname "${BASH_SOURCE[0]}")/.."
image="ghcr.io/${GITHUB_REPOSITORY:?}"
tags=("$version")
[[ "$version" == *-rc.* ]] || tags+=(latest)
export REGISTRY_USER="${GITHUB_ACTOR:?}" REGISTRY_TOKEN="${GITHUB_TOKEN:?}"
said="$(python3 for-docker/image.py push "$version" dist "$image" "${tags[@]}")"
echo "push-container: $said, as ${tags[*]}"
echo "digest=${said#*@}" >> "${GITHUB_OUTPUT:-/dev/null}"
