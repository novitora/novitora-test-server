#!/usr/bin/env bash
# Adds this run to published.json on the branch `results`. Usage, in a job that may write to the repository:
#   published/write-results.sh <folder with the tries> <places, with commas>
# STARTED is the time of the run, and TRIAL is not empty when the run tried a broken build.
# The branch holds one commit with one file: each run replaces it, so the repository does not grow every hour.
set -euo pipefail
tries=$1 places=$2
file=$(mktemp -d)/published.json
published/read-results.sh "$file"
node published/results.mjs "$tries" "$file" --places "$places" --id "$GITHUB_RUN_ID" --started "$STARTED" ${TRIAL:+--trial}
blob=$(git hash-object -w "$file")
tree=$(printf '100644 blob %s\tpublished.json\n' "$blob" | git mktree)
export GIT_AUTHOR_NAME=Novitora GIT_AUTHOR_EMAIL=api@novitora.com GIT_COMMITTER_NAME=Novitora GIT_COMMITTER_EMAIL=api@novitora.com
commit=$(git commit-tree "$tree" -m "Results of the published packages")
if [ -n "${GITHUB_TOKEN:-}" ]; then
  git -c credential.helper= -c 'credential.helper=!f() { echo username=x-access-token; echo "password=$GITHUB_TOKEN"; }; f' \
    push --quiet --force origin "$commit:refs/heads/results"
else
  git push --quiet --force origin "$commit:refs/heads/results"
fi
