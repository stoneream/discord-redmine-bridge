#!/usr/bin/env bash
# Create the next release tag, YYYY.MM.DD.N, on GITHUB_SHA and write it to GITHUB_OUTPUT as tag.
#
# The date is taken in Japan time. N counts the releases made on that date, from 0.
# The tag is created through the API before anything is built: creating a ref that
# already exists fails, so two runs can never take the same tag.
#
# Needs GH_TOKEN with contents: write, GITHUB_REPOSITORY, GITHUB_SHA and GITHUB_OUTPUT.
set -euo pipefail

date=$(TZ=Asia/Tokyo date +%Y.%m.%d)

next_number() {
  local refs ref n next=0
  refs=$(gh api "repos/$GITHUB_REPOSITORY/git/matching-refs/tags/$date." --jq '.[].ref')
  while read -r ref; do
    if [[ "$ref" =~ ^refs/tags/"$date"\.(0|[1-9][0-9]*)$ ]]; then
      n=${BASH_REMATCH[1]}
      if ((n >= next)); then
        next=$((n + 1))
      fi
    fi
  done <<<"$refs"
  echo "$next"
}

number=$(next_number)
for _ in 1 2 3 4 5; do
  tag="$date.$number"
  if output=$(gh api -X POST "repos/$GITHUB_REPOSITORY/git/refs" \
    -f ref="refs/tags/$tag" -f sha="$GITHUB_SHA" 2>&1); then
    echo "tag=$tag" >>"$GITHUB_OUTPUT"
    echo "Reserved tag $tag for commit $GITHUB_SHA."
    exit 0
  fi
  if [[ "$output" != *"Reference already exists"* ]]; then
    echo "$output" >&2
    exit 1
  fi
  # Another run took this number first.
  number=$((number + 1))
done

echo "::error::Could not reserve a release tag for $date."
exit 1
