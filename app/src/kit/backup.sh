#!/usr/bin/env bash
# ZealTerm backup. Installed by the ZealTerm app; runs from cron. Keeps the last KEEP backups.
set -u
DIR="$HOME/.zealterm"; . "$DIR/backup.conf"
DEST="${DEST:-$HOME/zealterm-backups}"; STAMP=$(date +%Y-%m-%d_%H%M); OUT="$DEST/$STAMP"; mkdir -p "$OUT"
D=docker; docker info >/dev/null 2>&1 || D="sudo -n docker"
ok=0; fail=0; failed=""
while IFS= read -r p; do
  [ -z "$p" ] && continue
  p="${p/#\~/$HOME}"
  if [ ! -e "$p" ]; then echo "skip (missing): $p"; continue; fi
  name=$(printf '%s' "$p" | sed 's#^/##; s#/#_#g')
  echo "backing up $p"
  if tar czf "$OUT/$name.tar.gz" --exclude=node_modules --exclude=.cache -C "$(dirname "$p")" "$(basename "$p")" 2>/dev/null \
     || sudo -n tar czf "$OUT/$name.tar.gz" --exclude=node_modules --exclude=.cache -C "$(dirname "$p")" "$(basename "$p")" 2>/dev/null; then ok=$((ok+1)); else fail=$((fail+1)); failed="$failed $p"; fi
done <<< "$(printf '%b' "${PATHS:-}")"
if [ "${VOLUMES:-0}" = 1 ] && command -v docker >/dev/null 2>&1; then
  for v in $($D volume ls -q 2>/dev/null); do
    echo "backing up docker volume $v"
    if $D run --rm -v "$v":/v:ro -v "$OUT":/b alpine tar czf "/b/volume_$v.tar.gz" -C /v . >/dev/null 2>&1; then ok=$((ok+1)); else fail=$((fail+1)); failed="$failed volume:$v"; fi
  done
fi
if [ -n "${RCLONE_REMOTE:-}" ] && command -v rclone >/dev/null 2>&1; then rclone copy "$OUT" "$RCLONE_REMOTE/$STAMP" && echo "uploaded to $RCLONE_REMOTE"; fi
ls -1d "$DEST"/*/ 2>/dev/null | sort | head -n -"${KEEP:-7}" | while read -r old; do rm -rf "$old" 2>/dev/null || sudo -n rm -rf "$old"; done
size=$(du -sh "$OUT" 2>/dev/null | cut -f1)
echo "$STAMP ok=$ok failed=$fail size=$size" >> "$DIR/backup.log"
tail -n 60 "$DIR/backup.log" > "$DIR/backup.log.tmp" && mv "$DIR/backup.log.tmp" "$DIR/backup.log"
[ "$fail" -gt 0 ] && [ -f "$DIR/notify.sh" ] && bash "$DIR/notify.sh" "Backup problem" "Could not back up:$failed" high warning
echo "BACKUP_DONE ok=$ok failed=$fail size=$size dir=$OUT"
