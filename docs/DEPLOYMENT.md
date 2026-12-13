# Deploying docAi for free

docAi keeps its database, uploaded files and reranker model on local disk (`data/`), and the reranker needs about 2 GB of memory. Most free hosts wipe their disk on restart or have too little memory, so this guide uses an **Oracle Cloud Always Free VM**: a real server with up to 4 ARM cores, 24 GB RAM and 200 GB of disk, at no cost. A free **DuckDNS** name gives it a domain, and **Caddy** adds HTTPS.

Both apps are served from one domain (`/api/*` goes to the backend, everything else to the frontend), so the session cookie works without cross-site settings.

The files used here are in [`deploy/`](../deploy):

| File | Purpose |
| --- | --- |
| `setup.sh` | Installs Node 22, Caddy and pm2, opens ports 80/443, writes `.env`, builds and starts everything |
| `update.sh` | Pulls the latest code, rebuilds and restarts |
| `Caddyfile` | HTTPS and routing for one domain |
| `ecosystem.config.cjs` | pm2 process list (`docai-api` on port 4000, `docai-web` on port 3000) |

## 1. Create the server (Oracle Cloud)

1. Sign up at [cloud.oracle.com](https://cloud.oracle.com). A card is needed to verify your identity; Always Free resources aren't charged.
2. **Compute → Instances → Create instance.**
   - Image: **Ubuntu 22.04** or later.
   - Shape: **Ampere → VM.Standard.A1.Flex**, 2 OCPUs and 12 GB memory.
   - Add your SSH public key (or let Oracle generate one and download it).
3. When it's running, copy its **public IP address**.
4. Open the instance's subnet → **Security List → Add Ingress Rules**: source `0.0.0.0/0`, TCP, destination ports `80,443`.

If Oracle says *out of capacity*, try another availability domain or try again later.

## 2. Get a free domain (DuckDNS)

1. Sign in at [duckdns.org](https://www.duckdns.org).
2. Add a subdomain, for example `mydocai`, and set its IP to the server's public IP.

Your address is now `mydocai.duckdns.org`.

## 3. Install docAi on the server

```bash
ssh ubuntu@<server-ip>
git clone https://github.com/shubham-pandey12/doc-ai.git
cd doc-ai
DOMAIN=mydocai.duckdns.org bash deploy/setup.sh
```

To share one Gemini key with every user, add it to the last command: `GEMINI_API_KEY=... DOMAIN=... bash deploy/setup.sh`. Without it, each user adds their own free key in Settings.

When the script finishes, open `https://mydocai.duckdns.org`. The first HTTPS request can take a few seconds while Caddy gets a certificate.

## Updating

```bash
cd doc-ai && bash deploy/update.sh
```

## Operating it

| Task | Command |
| --- | --- |
| Status | `pm2 status` |
| Logs | `pm2 logs docai-api` or `pm2 logs docai-web` |
| Restart | `pm2 restart all` |
| Caddy logs | `sudo journalctl -u caddy -n 50` |
| Back up | `tar czf docai-backup.tgz data .env` |

`data/` holds the database, uploaded files and the generated session and key-encryption secrets. Losing `data/key-encryption-secret` makes saved user Gemini keys unreadable, so back up `data/` and `.env` together.

## Troubleshooting

- **The site doesn't load:** check that ports 80 and 443 are open in the Oracle security list, and that the DuckDNS IP matches the server.
- **Signed out right after logging in:** `FRONTEND_ORIGIN` and `NEXT_PUBLIC_API_URL` in `.env` must both be `https://<your domain>`. `NEXT_PUBLIC_API_URL` is baked in at build time, so run `bash deploy/update.sh` after changing it.
- **Instance stopped by Oracle:** Oracle may reclaim Always Free instances that stay idle for a long time. Upgrading the account to Pay As You Go prevents that and still costs nothing within the free limits.

## Without a cloud account

You can run docAi on your own computer and expose it through a free tunnel such as Cloudflare Tunnel. Route `/api/*` to port 4000 and everything else to port 3000 on one hostname, as the Caddyfile does. It's only reachable while the computer is on.
