git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git fetch -q origin main cloudflare
git checkout -q -B cf origin/cloudflare
git checkout origin/main -- .
# Files deleted from main since the last sync are deleted here too. The last synced main commit is read from
# the newest "Sync cloudflare with main <sha>" message; files that exist only on this branch are never touched.
git fetch -q --depth 50 origin cloudflare
prev=$(git log -50 --format=%s origin/cloudflare | sed -n 's/^Sync cloudflare with main \([0-9a-f]\{40\}\)$/\1/p' | head -1)
if [ -n "$prev" ] && git fetch -q --depth 1 origin "$prev"; then
  git diff -z --no-renames --name-only --diff-filter=D "$prev" origin/main | while IFS= read -r -d "" f; do
    if [ -e "$f" ]; then git rm -q -- "$f"; echo "deleted on cloudflare: $f"; fi
  done
else
  echo "::notice::no recorded main commit in the cloudflare log: deletions are not synced this time"
fi
# Cloudflare Workers refuses assets over 25 MiB (the whole deploy fails). Any such file goes into
# .assetsignore here, by itself; worker.js then serves it from GitHub Pages (any asset 404 falls back there).
find . -path ./.git -prune -o -type f -size +25M -print | sed 's#^\./##' | while read -r f; do
  grep -qxF "$f" .assetsignore || { echo "$f" >> .assetsignore; echo "::warning::$f is over 25 MiB: added to .assetsignore on the cloudflare branch (served from GitHub Pages)"; }
done
git add -A
if git diff --cached --quiet; then echo "cloudflare already matches main"; exit 0; fi
git commit -m "Sync cloudflare with main $(git rev-parse origin/main)"
git push origin cf:cloudflare
