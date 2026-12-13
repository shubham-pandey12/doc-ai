#!/usr/bin/env bash
# One-time (and repeatable) setup of docAi on a fresh Ubuntu server.
# Usage: DOMAIN=mydocai.duckdns.org bash deploy/setup.sh
# Optional: GEMINI_API_KEY=... to give every user a shared key.
set -euo pipefail

if [ -z "${DOMAIN:-}" ]; then
  echo "Set DOMAIN first, for example: DOMAIN=mydocai.duckdns.org bash deploy/setup.sh" >&2
  exit 1
fi

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP_DIR"

echo "==> Installing system packages (Node 22, Caddy)"
sudo apt-get update -y
sudo apt-get install -y curl ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https iptables-persistent
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update -y
  sudo apt-get install -y caddy
fi

echo "==> Opening ports 80 and 443 in the server firewall"
# Oracle's Ubuntu images reject everything but SSH in iptables by default.
for port in 80 443; do
  sudo iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null || sudo iptables -I INPUT -p tcp --dport "$port" -j ACCEPT
done
sudo netfilter-persistent save

echo "==> Writing .env"
if [ ! -f .env ]; then
  {
    echo "NODE_ENV=production"
    echo "FRONTEND_ORIGIN=https://$DOMAIN"
    echo "NEXT_PUBLIC_API_URL=https://$DOMAIN"
    echo "GEMINI_API_KEY=${GEMINI_API_KEY:-}"
  } > .env
  chmod 600 .env
else
  echo ".env already exists, leaving it as is"
fi

echo "==> Installing dependencies and building"
npm ci
npm run build

echo "==> Configuring Caddy (HTTPS for $DOMAIN)"
sed "s/{\$DOMAIN}/$DOMAIN/" deploy/Caddyfile | sudo tee /etc/caddy/Caddyfile >/dev/null
sudo systemctl enable caddy
sudo systemctl reload caddy || sudo systemctl restart caddy

echo "==> Starting the apps with pm2"
sudo npm install -g pm2
pm2 startOrReload deploy/ecosystem.config.cjs
pm2 save
sudo env PATH="$PATH" pm2 startup systemd -u "$USER" --hp "$HOME" >/dev/null

echo
echo "docAi is running at https://$DOMAIN"
echo "If it doesn't load, check that ports 80 and 443 are open in the cloud firewall (Oracle: subnet security list)."
