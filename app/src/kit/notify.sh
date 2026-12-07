#!/usr/bin/env bash
# ZealTerm: send a phone notification (ntfy and/or Telegram). Usage: notify.sh "Title" "Message" [high|default|low] [emoji-tag]
. "$HOME/.zealterm/monitor.conf" 2>/dev/null
title="$1"; msg="$2"; prio="${3:-default}"; tag="${4:-computer}"
# emoji go in ntfy Tags (header values must stay plain ASCII)
case "$tag" in red_circle) emo="🔴";; white_check_mark) emo="✅";; warning) emo="⚠️";; *) emo="🖥";; esac
sent=0
if [ -n "${NTFY_URL:-}" ]; then
  curl -s -m 15 -H "Title: $title" -H "Priority: $prio" -H "Tags: $tag" -d "$msg" "$NTFY_URL" >/dev/null && sent=1
fi
if [ -n "${TG_TOKEN:-}" ] && [ -n "${TG_CHAT:-}" ]; then
  curl -s -m 15 "${TG_API:-https://api.telegram.org}/bot$TG_TOKEN/sendMessage" --data-urlencode "chat_id=$TG_CHAT" --data-urlencode "text=$emo $title
$msg" >/dev/null && sent=1
fi
[ "$sent" = 1 ]
