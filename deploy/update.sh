#!/usr/bin/env bash
# Pull the latest code, rebuild and restart. Run on the server from anywhere.
set -euo pipefail
cd "$(dirname "$0")/.."
git pull --ff-only
npm ci
npm run build
pm2 startOrReload deploy/ecosystem.config.cjs
pm2 save
echo "Updated and restarted."
