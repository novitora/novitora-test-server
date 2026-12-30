#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
# Usage: scripts/release/build.sh fetch
#        scripts/release/build.sh build <version> <output folder>
# Runs inside the image of image.txt; in-container.sh starts it. `fetch` puts the tool that makes the wheel and what it needs,
# each with the checksum in build-constraints.txt, into uv's cache at /cache/uv, as ready wheels, so nothing of them runs.
# `build` needs no network, only that cache. It makes all that goes out under one number: the package for npm, the wheel for
# PyPI and the container. All three hold the one server of this repository.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
export UV_CACHE_DIR=/cache/uv UV_LINK_MODE=copy UV_NO_PROGRESS=1 UV_PYTHON_DOWNLOADS=never
case "${1:-}" in
fetch)
  uv venv --quiet /tmp/fetch
  uv pip install --python /tmp/fetch --only-binary :all: --require-hashes -r build-constraints.txt
  ;;
build)
  version="${2:?version}" out="${3:?output folder}"
  python3 scripts/release/pack.py gather "$version"
  # Only a trial can be broken on purpose, to see that nothing broken gets out.
  [[ "${BROKEN_ON_PURPOSE:-none}" == none || "$version" == *rc* ]] || { echo "build: $version is no trial" >&2; exit 1; }
  case "${BROKEN_ON_PURPOSE:-}" in
  "" | none) ;;
  changed-files) echo "// changed on purpose" >> for-node/server/basics.mjs ;;
  cannot-be-imported) echo 'throw new Error("broken on purpose");' >> for-node/server/basics.mjs ;;
  *) echo "build: BROKEN_ON_PURPOSE=$BROKEN_ON_PURPOSE?" >&2; exit 1 ;;
  esac
  python3 scripts/release/pack.py npm "$version" "$out"
  UV_OFFLINE=1 uv build --quiet --wheel --require-hashes --build-constraints build-constraints.txt --out-dir "$out" for-python
  rm -f "$out/.gitignore"
  python3 for-docker/image.py make "$version" "$out"
  ;;
*) echo "usage: build.sh fetch | build <version> <output folder>" >&2; exit 1 ;;
esac
