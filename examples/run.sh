#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
# Runs every example of the READMEs as a stranger would: unchanged, in an empty project, with our packages as they go out and
# the libraries from the registries. Where the tests themselves run there is no network.
#
# Usage: examples/run.sh [<folder> <version>]     about a minute; needs Docker, Node.js, npm and uv
# The folder is what scripts/release/in-container.sh made for this version. Without it, that builds the last commit first.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
image="novitora-test-server:trial"
work="$(mktemp -d "${TMPDIR:-/tmp}/examples-XXXXXX")"
name="examples-$$"
clean() {
  docker rm -f "$name" > /dev/null 2>&1 || true
  docker network rm "$name" > /dev/null 2>&1 || true
}
trap clean EXIT
mkdir "$work/node" "$work/python" "$work/bin"

made="${1:-$work/made}" version="${2:-0.0.0}"
[ -n "${1:-}" ] || scripts/release/in-container.sh "$version" "$made" > /dev/null
cp "$made"/*.tgz "$made"/*.whl "$work"
python3 for-docker/image.py load "$version" "$made" "$image"
python3 examples/take-out.py for-node/README.md js "$work/node" 'example-{}.test.js'
python3 examples/take-out.py for-python/README.md python "$work/python" 'test_example_{}.py'

(cd "$work/node" && npm init -y > /dev/null && npm pkg set type=module && npm install --silent --no-audit --no-fund --ignore-scripts @novitora/sdk ../*.tgz) &
one=$!
docker run --rm -v "$work:/work" -w /work/python python:3.13-slim sh -c \
  "pip install -q --root-user-action ignore --disable-pip-version-check --target /work/packages pytest novitora ../*.whl && chown -R $(id -u):$(id -g) /work/packages" &
two=$!
wait "$one"
wait "$two"

echo "== Node.js, no network"
docker run --rm --network none -v "$work/node:/work:ro" -w /work node:24-slim node --test
echo "== pytest with Node.js, no network"
docker rm -f "$name" > /dev/null 2>&1 || true
docker create --name "$name" node:24-slim > /dev/null
docker cp -q "$name:/usr/local/bin/node" "$work/bin/node"
docker rm "$name" > /dev/null
docker run --rm --network none -v "$work:/work:ro" -w /work/python -e PYTHONPATH=/work/packages -e PYTHONDONTWRITEBYTECODE=1 \
  -e PATH=/work/bin:/usr/local/bin:/usr/bin:/bin python:3.13-slim python -m pytest -q -p no:cacheprovider
echo "== the server in Docker, started from Python, without Node.js"
mkdir "$work/only-docker"
ln -s "$(command -v docker)" "$work/only-docker/docker"
uv venv -q --python 3.13 "$work/venv"
uv pip install -q --python "$work/venv" pytest novitora "$work"/*.whl
(cd "$work/python" && PATH="$work/only-docker" NOVITORA_TEST_SERVER_IMAGE="$image" "$work/venv/bin/python" -m pytest -q -p no:cacheprovider)

echo "== the container"
docker network create "$name" > /dev/null
docker run -d --rm --name "$name" --network "$name" --network-alias novitora -p 127.0.0.1::8787 "$image" > /dev/null
for _ in $(seq 1 60); do
  [ "$(docker inspect "$name" --format '{{.State.Health.Status}}')" != healthy ] || break
  sleep 0.5
done
[ "$(docker inspect "$name" --format '{{.State.Health.Status}}')" = healthy ] || { echo "it never became healthy" >&2; docker logs "$name" >&2; exit 1; }
node examples/container.mjs "http://localhost:$(docker port "$name" 8787/tcp | head -1 | cut -d: -f2)" localhost
docker run --rm --network "$name" --network-alias app -v "$PWD/examples:/examples:ro" node:24-slim node /examples/container.mjs http://novitora:8787 app
echo "all examples run"
