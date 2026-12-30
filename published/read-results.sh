#!/usr/bin/env bash
# Writes published.json from the branch `results` into a file. Usage: published/read-results.sh <file>
# Without the branch there is no file. A branch that is there and cannot be read is an error, or the earlier runs would
# be lost. Asked by git, because GitHub's address for single files can be five minutes behind.
set -euo pipefail
known=$(git ls-remote origin refs/heads/results)
[ -n "$known" ] || exit 0
git fetch --quiet --depth 1 origin results
git show FETCH_HEAD:published.json > "$1"
