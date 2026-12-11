#!/usr/bin/env bash
# Copy ./site into the public GitHub Pages repo AcruxCore/bike-shop-test and push it.
# Usage: ./publish_site.sh   (needs gh signed in with push access to the AcruxCore org)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="AcruxCore/bike-shop-test"
python3 "$HERE/build_site.py"
python3 "$HERE/check_site.py" --local-only
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
gh repo clone "$REPO" "$TMP/repo" -- --quiet
rsync -a --delete --exclude .git --exclude README.md "$HERE/site/" "$TMP/repo/"
cat > "$TMP/repo/README.md" <<'MD'
# Fernhill Cycle Works (made-up test site)

Fernhill Cycle Works is a made-up shop. Its pages exist to test website chatbots for an
AcruxCore blog post. Every fact on it is invented. The source and the test data are in
`scripts/blogs/tidio-alternatives/` of https://github.com/AcruxCore/AcruxCore.
MD
touch "$TMP/repo/.nojekyll"
cd "$TMP/repo"
git add -A
if git diff --cached --quiet; then echo "no changes"; exit 0; fi
git -c user.name="$(git config --global user.name)" commit -q -m "Publish test site"
git push -q origin HEAD:main
echo "pushed to $REPO"
