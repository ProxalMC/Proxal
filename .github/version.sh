#!/usr/bin/env bash
# The version of what is on main: the last release, raised by the titles of what was merged since.
# feat makes 0.3.0 out of 0.2.1, fix makes 0.2.2. Everything else is no release and keeps the number.
set -euo pipefail

last=$(git describe --tags --abbrev=0 --match 'v*')
IFS=. read -r major minor patch <<< "${last#v}"
# All since then, not only the newest: the run of an earlier one may have failed.
news=$(git log --reverse --format=%s "$last..HEAD" | grep -E '^(feat|fix)(\([^)]*\))?!?: ' || true)

if grep -q '^feat' <<< "$news"; then minor=$((minor + 1)) patch=0
elif [ -n "$news" ]; then patch=$((patch + 1))
fi

echo "version=$major.$minor.$patch"
echo "release=$([ -n "$news" ] && echo true || echo false)"
# Every line in between starts with a dash, so no title can end the list early.
echo 'notes<<END'
sed -nE 's/^[a-z]+(\([^)]*\))?!?: +(.)/- \U\2/p' <<< "$news"
echo 'END'
