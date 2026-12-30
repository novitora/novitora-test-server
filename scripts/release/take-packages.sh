#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
# Usage: scripts/release/take-packages.sh <ending> [<ending> ...]
# Puts the files with these endings from out/, where the plan and the list of parts lie beside them, alone into dist/: PyPI's
# upload takes everything in its folder, and what we signed is compared with everything in it.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
[[ $# -gt 0 ]] || { echo "usage: take-packages.sh <ending> [<ending> ...]" >&2; exit 1; }
mkdir dist
for ending in "$@"; do cp out/*"$ending" dist/; done
ls dist
