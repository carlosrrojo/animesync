# AnimeSync

A lightweight, single-user, self-hosted web application for browsing and streaming Japanese-audio anime with English and Spanish subtitles.

- **Zero-build frontend** — clean dark-mode SPA using native ES modules and bundled `hls.js`.
- **Single-container & zero external DB** — Node.js 22 with built-in `node:sqlite` for persistent **Keep Watching** progress and **Watchlist**.
- **Hardened media proxy** — HMAC-SHA256 signed `/proxy/v1` endpoint with SSRF/private-IP protection, M3U8 playlist rewriting, Range seeking, and WebVTT subtitle handling.
- **Pluggable providers** — built-in primary/fallback catalog resolution (`miruro`, `consumet`, `hianime`, `allanime`) with self-healing legacy ID migration.

---

## Quick Start (Docker)

```bash
git clone https://github.com/<your-username>/animesync.git
cd animesync
docker compose up -d --build
```

Open **http://localhost:3001** in your browser. No `.env` file or account setup is required to get started.

To customize settings (such as a persistent `PROXY_SECRET` or a different port):

```bash
cp .env.example .env
# Edit .env as needed
docker compose up -d
```

---

## Running Without Docker (Node.js 22+)

AnimeSync uses Node.js 22's built-in `node:sqlite` module, so no native C++ compilation is required.

```bash
npm ci
npm start        # production mode (port 3001)
# or for live reload during development:
npm run dev
```

---

## Configuration

All environment variables are optional and can be set in `.env` or your Docker Compose environment:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3001` | HTTP listen port |
| `NODE_ENV` | `development` (`production` in Docker) | Runtime mode |
| `DB_PATH` | `./data/animesync.db` (`/app/data/animesync.db` in Docker) | SQLite database file path |
| `PROXY_SECRET` | *(random on startup)* | HMAC-SHA256 secret signing `/proxy/v1` URLs. Set a static secret (`openssl rand -hex 32`) so active stream links survive restarts |
| `ANIME_PROVIDER` | `miruro` | Primary provider: `miruro`, `consumet`, `hianime`, or `allanime` |
| `CONSUMET_SOURCE` | `hianime` | Consumet sub-source (`hianime`, `animepahe`, `animekai`, `animeunity`) |
| `ALLANIME_PASSPHRASE` | *(built-in default)* | Optional passphrase override for AllAnime decryption |

---

## Security & Reverse Proxy

AnimeSync is intentionally designed as a **single-user, zero-authentication** application for personal homelabs and LANs.

If you expose it beyond your local network, protect it with one of the following:
- A private mesh VPN such as **Tailscale** or **WireGuard** (recommended).
- A reverse proxy with authentication (e.g., **Caddy** `basic_auth`, **Nginx** `auth_basic`, **Authelia**, or **Cloudflare Access**).

### Example Caddyfile (with Basic Auth)

```caddyfile
anime.example.com {
    basic_auth {
        # Generate hash with: caddy hash-password
        myuser $2a$14$...
    }
    reverse_proxy 127.0.0.1:3001
}
```

### Example Nginx Config

```nginx
server {
    listen 443 ssl http2;
    server_name anime.example.com;

    auth_basic "AnimeSync";
    auth_basic_user_file /etc/nginx/.htpasswd;

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
    }
}
```

---

## Self-Hosting Network Note (Home Server vs. Cloud VPS)

Most third-party anime catalog sites sit behind Cloudflare Bot Management, which scores known datacenter/cloud ASNs (Hetzner, DigitalOcean, OVH, AWS, etc.) as automated traffic and may respond with `HTTP 403` / Cloudflare challenges.

- **Recommended:** Self-host on a home server, NAS, mini PC, or Raspberry Pi on a residential network.
- If a provider becomes unavailable or rate-limited, switch `ANIME_PROVIDER` in `.env` (e.g. `miruro`, `consumet`, `hianime`, `allanime`). Saved watchlist and Keep Watching entries auto-migrate to the active provider when opened, or you can batch-migrate them with:

```bash
npm run migrate:providers -- --dry-run
npm run migrate:providers
```

---

## Architecture

```text
src/
├── server.js             # Express 5 REST API, static SPA serving, graceful shutdown
├── animeService.js       # Provider facade with TTL cache & automatic fallback
├── proxyService.js       # HMAC-SHA256 /proxy/v1 media & subtitle proxy + M3U8 rewriter
├── db/
│   ├── database.js       # Node.js 22 built-in SQLite (WAL mode)
│   └── libraryStore.js   # Watch history (Keep Watching) & Watchlist persistence
├── providers/            # Pluggable BaseProvider implementations (Miruro, Consumet, HiAnime, AllAnime)
├── utils/                # Rate limiter, DNS/IP SSRF filter, anime title matcher
└── public/               # Zero-build frontend (index.html, app.js, hls.min.js)
```

---

## Development & Testing

```bash
npm ci
npm test
```

Healthcheck endpoint:

```bash
curl -sf http://localhost:3001/healthz
```

---

## Disclaimer

AnimeSync does **not** host, store, or distribute any video files. All catalog metadata and media streams are resolved on demand from third-party providers via pluggable adapters. You are responsible for ensuring your usage complies with applicable local laws.

## License

[MIT](LICENSE)

