#!/usr/bin/env bash
# ZealTerm sync server installer for an Oracle Cloud (or any Linux) VM.
# Safe to re-run: keeps existing data and .env, rebuilds and restarts the container.
#
#   cd ~/zealterm-sync && bash install.sh
#   DOMAIN=sync.zealcoder.in bash install.sh   # also set up HTTPS via your existing Caddy or Nginx
set -euo pipefail
cd "$(dirname "$0")"
say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }

SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"

# ---------- docker ----------
if ! command -v docker >/dev/null 2>&1; then
  say "Installing Docker"
  curl -fsSL https://get.docker.com | $SUDO sh
  $SUDO usermod -aG docker "${USER:-$(whoami)}" || true
fi
DOCKER="docker"; docker info >/dev/null 2>&1 || DOCKER="$SUDO docker"
if $DOCKER compose version >/dev/null 2>&1; then COMPOSE="$DOCKER compose"
elif command -v docker-compose >/dev/null 2>&1; then COMPOSE="$SUDO docker-compose"
else say "Installing docker compose plugin"; ($SUDO apt-get update -y && $SUDO apt-get install -y docker-compose-plugin) || $SUDO dnf install -y docker-compose-plugin; COMPOSE="$DOCKER compose"; fi

# ---------- config ----------
if [ ! -f .env ]; then
  CODE="${SIGNUP_CODE:-$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 16)}"
  cat > .env <<EOF
ALLOW_SIGNUP=true
SIGNUP_CODE=$CODE
TRUST_PROXY=true
EOF
  say "Created .env (signup code: $CODE)"
elif [ -n "${SIGNUP_CODE:-}" ]; then
  sed -i "s/^SIGNUP_CODE=.*/SIGNUP_CODE=$SIGNUP_CODE/" .env
fi
# ---------- pick a free host port (8787 may already be used by another app) ----------
# busy = something accepts connections on it (works without ss/netstat)
port_busy() { timeout 1 bash -c "exec 3<>/dev/tcp/127.0.0.1/$1" 2>/dev/null; }
CUR_PORT="$(grep -E '^HOST_PORT=' .env | cut -d= -f2 || true)"
# our own container holding the port is fine; stop it first so the check sees the real state
$DOCKER rm -f zealterm-sync >/dev/null 2>&1 || true
if [ -z "$CUR_PORT" ] || port_busy "$CUR_PORT"; then
  P=8787; while port_busy "$P"; do P=$((P+1)); done
  sed -i '/^HOST_PORT=/d' .env; echo "HOST_PORT=$P" >> .env
  [ -n "$CUR_PORT" ] && [ "$CUR_PORT" != "$P" ] && say "Port $CUR_PORT is busy, using $P instead"
  CUR_PORT=$P
fi
PORT_USED="$CUR_PORT"
mkdir -p data
# container runs as uid 1000 (node); make sure it can write its data
$SUDO chown -R 1000:1000 data 2>/dev/null || true

# ---------- run ----------
say "Building and starting the container"
$COMPOSE up -d --build
for i in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:$PORT_USED/api/health >/dev/null 2>&1; then ok=1; break; fi; sleep 1
done
[ "${ok:-}" = 1 ] || { $COMPOSE logs --tail 50; echo "Server did not become healthy"; exit 1; }
say "Sync server is running on 127.0.0.1:$PORT_USED"

# ---------- HTTPS (optional, only when DOMAIN is given) ----------
if [ -n "${DOMAIN:-}" ]; then
  if command -v caddy >/dev/null 2>&1 && [ -f /etc/caddy/Caddyfile ]; then
    if grep -q "^$DOMAIN" /etc/caddy/Caddyfile; then say "Caddy already has $DOMAIN: make sure its reverse_proxy uses 127.0.0.1:$PORT_USED"; else
      say "Adding $DOMAIN to Caddy"
      $SUDO cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak.zealterm
      printf '\n%s {\n    reverse_proxy 127.0.0.1:%s\n}\n' "$DOMAIN" "$PORT_USED" | $SUDO tee -a /etc/caddy/Caddyfile >/dev/null
      if $SUDO caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1; then $SUDO systemctl reload caddy
      else $SUDO cp /etc/caddy/Caddyfile.bak.zealterm /etc/caddy/Caddyfile; echo "Caddy config invalid, reverted"; exit 1; fi
    fi
  elif command -v nginx >/dev/null 2>&1; then
    CONF=/etc/nginx/conf.d/zealterm-sync.conf
    [ -d /etc/nginx/sites-available ] && CONF=/etc/nginx/sites-available/zealterm-sync
    if [ -f "$CONF" ]; then
      say "Nginx config exists ($CONF), pointing it at port $PORT_USED"
      $SUDO sed -i "s#proxy_pass http://127.0.0.1:[0-9]*;#proxy_pass http://127.0.0.1:$PORT_USED;#" "$CONF"
      if $SUDO nginx -t >/dev/null 2>&1; then $SUDO systemctl reload nginx; else echo "nginx -t failed, check $CONF"; fi
    else
      say "Adding $DOMAIN to Nginx"
      $SUDO tee "$CONF" >/dev/null <<EOF
server {
    listen 80;
    server_name $DOMAIN;
    location / {
        proxy_pass http://127.0.0.1:$PORT_USED;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        client_max_body_size 25m;
        proxy_read_timeout 3600s;
    }
}
EOF
      [ -d /etc/nginx/sites-enabled ] && $SUDO ln -sf "$CONF" /etc/nginx/sites-enabled/zealterm-sync
      if $SUDO nginx -t >/dev/null 2>&1; then $SUDO systemctl reload nginx
      else $SUDO rm -f "$CONF" /etc/nginx/sites-enabled/zealterm-sync; echo "Nginx config invalid, removed"; exit 1; fi
      if command -v certbot >/dev/null 2>&1; then
        $SUDO certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect || echo "certbot failed: check that $DOMAIN points to this server, then run: sudo certbot --nginx -d $DOMAIN"
      else echo "Install certbot for HTTPS: sudo apt install certbot python3-certbot-nginx && sudo certbot --nginx -d $DOMAIN"; fi
    fi
  else
    echo "No Caddy or Nginx found. Point a reverse proxy at 127.0.0.1:$PORT_USED (see README)."
  fi
  say "Done: https://$DOMAIN"
fi
echo "Signup code: $(grep ^SIGNUP_CODE .env | cut -d= -f2)"
