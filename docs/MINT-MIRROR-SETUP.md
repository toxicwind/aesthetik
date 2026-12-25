# mint.mildlyawesome.com Mirror Setup

`aesthetik` (`:25270`) stores static sites under `/home/toxic/.local/state/aesthetik/sites/<slug>/` with metadata in `sites.json`.
`bin/mint-mirror.ts` builds an atomic staging tree with `index.html`, `manifest.json` (SHA-256 per file and per site), and `s/<slug>/...`, then diffs against the last synced manifest and syncs via `rsync` over SSH.

## Current Status (2026-12-23)

- Local `aesthetik` daemon: live on `http://10.0.0.218:25270/` (28 sites under `/s/`).
- Origin SSH: `root@172.96.160.178` (`/opt/dedi-ops`) reachable with `rsync` installed (414G free).
- `mildlyawesome.com` and `cannabis.mildlyawesome.com`: live HTTP/2 200 via Cloudflare Tunnel `dfc41b95-33b6-427b-ab18-be1211c19bda` -> Traefik v2.11 -> `nginx:alpine` containers.
- `mint.mildlyawesome.com`: **live HTTP/2 200** via Cloudflare proxy (added to repo `cloudflared/config.yml` on 2026-12-23; verify `docker-compose.modern.yml` alignment on origin).

## CLI Usage

```bash
cd /home/toxic/pens/dedicated/product/aesthetik

# Dry-run mirror (builds staging tree + manifest diff, touches nothing remote)
bun run mirror:mint plan

# Check local mirror state + DNS/HTTP probe on mint.mildlyawesome.com
bun run mirror:mint status

# Sync all sites live via rsync over SSH
bun run mirror:mint mirror --live

# Sync only an allowlist or subset of slugs
bun run mirror:mint mirror --live --slug cartoon-network-compare,pen-diamond-showcase
bun run mirror:mint mirror --live --allowlist ./mint-allowlist.txt

# Exclude specific slugs
bun run mirror:mint mirror --live --exclude dune

# Continuous watch mode (fs.watch + 30s poll fallback)
bun run mirror:mint watch --live --interval 30
```

## Environment Overrides

- `MINT_MIRROR_HOST` (default: `root@172.96.160.178`)
- `MINT_MIRROR_REMOTE_DIR` (default: `/opt/dedi-ops/www/mint`)
- `MINT_MIRROR_PUBLIC_URL` (default: `https://mint.mildlyawesome.com`)
- `MINT_MIRROR_STAGE_DIR` (default: `<stateDir>/mint-stage`)
- `MINT_MIRROR_MANIFEST` (default: `<stateDir>/mint-mirror-manifest.json`)
- `MINT_ALLOWLIST_FILE` (optional `.json` or newline text file of slugs)

## One-Time Edge Setup Required (Approval Needed Before Live Cutover)

1. **Cloudflare DNS** (no `CF_` / `CLOUDFLARE_` API credentials exist on `pens`):
   Add a proxied `CNAME` record in the `mildlyawesome.com` zone:
   - Name: `mint`
   - Target: `dfc41b95-33b6-427b-ab18-be1211c19bda.cfargotunnel.com`
   - Proxy status: Proxied (orange cloud)

2. **`/opt/dedi-ops/cloudflared/config.yml`** on `172.96.160.178`:
   Add before the final `- service: http_status:404` catch-all:
   ```yaml
     - hostname: mint.mildlyawesome.com
       service: https://127.0.0.1:443
       originRequest:
         noTLSVerify: true
         httpHostHeader: mint.mildlyawesome.com
   ```

3. **`/opt/dedi-ops/docker-compose.modern.yml`** on `172.96.160.178`:
   Add matching the existing `moment` / `cannabis` pattern:
   ```yaml
     mint:
       image: nginx:alpine
       container_name: mint
       restart: unless-stopped
       volumes:
       - ./www/mint:/usr/share/nginx/html:ro
       networks:
       - web_net
       labels:
       - traefik.enable=true
       - traefik.http.routers.mint.rule=Host(`mint.mildlyawesome.com`)
       - traefik.http.routers.mint.entrypoints=websecure
       - traefik.http.routers.mint.tls.certresolver=letsencrypt
       - traefik.http.services.mint.loadbalancer.server.port=80
   ```

4. Apply on origin (after DNS record is in place):
   ```bash
   ssh root@172.96.160.178 'mkdir -p /opt/dedi-ops/www/mint && cd /opt/dedi-ops && docker compose -f docker-compose.modern.yml up -d mint && docker compose -f docker-compose.modern.yml restart cloudflared'
   ```
