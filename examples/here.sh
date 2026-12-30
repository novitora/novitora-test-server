#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
# The examples of both READMEs on this machine as it is, macOS and Windows too: with its own Node.js and Python, without
# Docker. run.sh tries more, and without a network, but only where Linux containers run.
#
# Usage: examples/here.sh <folder>     needs Node.js, npm, Python and uv; the folder is what in-container.sh made
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
made="$(cd "${1:?usage: examples/here.sh <folder>}" && pwd)"
work="$(mktemp -d)"
mkdir "$work/node" "$work/python"
uv run --no-project python examples/take-out.py for-node/README.md js "$work/node" 'example-{}.test.js'
uv run --no-project python examples/take-out.py for-python/README.md python "$work/python" 'test_example_{}.py'
cp "$made"/*.tgz "$work/node/test-server.tgz"
cp "$made"/*.whl "$work/python/"

cd "$work/node"
npm init -y > /dev/null
npm pkg set type=module
npm install --silent --no-audit --no-fund --ignore-scripts @novitora/sdk ./test-server.tgz
# Node.js 22 does not know `await using`. There the README says to stop the server yourself.
if [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 24 ]; then
  sed -i.before -e '1i\
import { after } from "node:test";
' -e 's/await using server = \(.*\);/const server = \1; after(() => server.stop());/' example-*.test.js
fi
node --test
cd "$work/python"
uv venv --quiet
uv pip install --quiet pytest novitora ./*.whl
uv run --no-project python -m pytest -q
