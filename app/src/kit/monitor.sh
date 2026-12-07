#!/usr/bin/env bash
# ZealTerm server monitor. Installed by the ZealTerm app; runs from cron every 5 minutes.
# Sends a phone notification when something breaks and again when it is fixed.
set -u
DIR="$HOME/.zealterm"; . "$DIR/monitor.conf"
STATE="$DIR/monitor.state"; LOG="$DIR/alerts.log"; touch "$STATE"
NAME="${NAME:-$(hostname)}"
if [ "${1:-}" = "--test" ]; then bash "$DIR/notify.sh" "ZealTerm test" "Alerts for $NAME are working." default white_check_mark && echo "TEST_SENT" || echo "TEST_FAILED"; exit 0; fi
D=docker; docker info >/dev/null 2>&1 || D="sudo -n docker"
declare -a keys msgs
add() { keys+=("$1"); msgs+=("$2"); }

pct=$(df -P / | awk 'NR==2{gsub("%","",$5); print $5}')
[ -n "$pct" ] && [ "$pct" -ge "${DISK_MAX:-90}" ] && add "disk" "Disk is $pct% full"
mem=$(free | awk 'NR==2{ if ($2>0) printf "%d", ($2-$7)*100/$2 }')
[ -n "$mem" ] && [ "$mem" -ge "${MEM_MAX:-90}" ] && add "mem" "Memory is $mem% used"
running=0
if command -v docker >/dev/null 2>&1; then
  while IFS='|' read -r cname cstate cstatus; do
    [ -z "$cname" ] && continue
    if [ "$cstate" = "running" ]; then
      running=$((running+1))
      case "$cstatus" in *unhealthy*) add "ctr:$cname" "App $cname is unhealthy";; esac
    else
      case "$cstatus" in "Exited (0)"*|Created*) ;; *) add "ctr:$cname" "App $cname is down ($cstatus)";; esac
    fi
  done < <($D ps -a --format '{{.Names}}|{{.State}}|{{.Status}}' 2>/dev/null)
fi
for u in ${URLS:-}; do
  code=$(curl -s -o /dev/null -m 15 -w '%{http_code}' "$u")
  if [ "$code" = "000" ] || [ "$code" -ge 500 ] 2>/dev/null; then add "url:$u" "$u is not responding (HTTP $code)"; fi
  case "$u" in https://*)
    h=${u#https://}; h=${h%%/*}
    end=$(echo | timeout 10 openssl s_client -servername "$h" -connect "$h:443" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
    if [ -n "$end" ]; then days=$(( ( $(date -d "$end" +%s) - $(date +%s) ) / 86400 )); [ "$days" -lt "${SSL_DAYS:-14}" ] && add "ssl:$h" "SSL certificate for $h expires in $days days"; fi;;
  esac
done

now=$(date '+%Y-%m-%d %H:%M')
new_state=""
for i in "${!keys[@]}"; do
  k="${keys[$i]}"; m="${msgs[$i]}"
  new_state="$new_state$k	$m
"
  if ! grep -qF "$k	" "$STATE"; then
    echo "$now PROBLEM $m" >> "$LOG"
    bash "$DIR/notify.sh" "$NAME: problem" "$m" high red_circle
  fi
done
while IFS='	' read -r k m; do
  [ -z "$k" ] && continue
  if ! printf '%s' "$new_state" | grep -qF "$k	"; then
    echo "$now FIXED $m" >> "$LOG"
    bash "$DIR/notify.sh" "$NAME: fixed" "Back to normal (was: $m)" low white_check_mark
  fi
done < "$STATE"
printf '%s' "$new_state" > "$STATE"
tail -n 200 "$LOG" > "$LOG.tmp" 2>/dev/null && mv "$LOG.tmp" "$LOG"

# small status file for the app and the home-screen widget
issues_json=$(for m in "${msgs[@]}"; do printf '%s' "$m" | sed 's/\\/\\\\/g; s/"/\\"/g; s/^/"/; s/$/",/'; done | sed 's/,$//')
ok=true; [ "${#keys[@]}" -gt 0 ] && ok=false
printf '{"name":"%s","ok":%s,"issues":[%s],"running":%d,"disk":%s,"mem":%s,"time":%d}\n' "$NAME" "$ok" "$issues_json" "$running" "${pct:-0}" "${mem:-0}" "$(date +%s)" > "$DIR/status.json"
[ -n "${STATUS_URL:-}" ] && curl -s -m 15 -X PUT -H 'content-type: application/json' --data @"$DIR/status.json" "$STATUS_URL" >/dev/null
exit 0
