# Deploying CrossPaths

CrossPaths runs as one Docker container on any Linux host (a cloud VM, a VPS, or a container
platform that supports a persistent volume). ARM64 and x86 both work.

## 0. Sizing

CrossPaths is built for a small machine (2 GB RAM is enough): one container, SQLite (no
database container), one worker, one check at a time, 900 MB memory cap, 80 MB upload limit.

## 1. Install

1. Install Docker with the Compose plugin on the host.
2. Copy the `server/` folder to the host, e.g. `/opt/crosspaths`.
3. Copy `.env.example` to `.env` and set at least `INVITE_CODE`.
4. From that folder: `docker compose up -d --build`. The first build downloads the Python
   image and packages (a few minutes).
5. Put HTTPS in front of it (section 2), then open `https://<your-domain>` and create an
   account with your invite code.

**Without building:** DevStore publishes each release as `ghcr.io/qawalah/crosspaths`. In
`docker-compose.yml`, comment out `build: .`, uncomment the `image:` line and remove the four
code mounts (`./server`, `./crosspaths`, `./wsgi.py`, `./VERSION`), keeping `./data`. Then you
only need `docker-compose.yml` and `.env` on the host: start with `docker compose up -d`, and
update with `docker compose pull && docker compose up -d`.

Data lives in `./data` next to `docker-compose.yml` (SQLite DB, encrypted timelines,
`keys.json`). It must be on persistent storage and backed up: **losing `keys.json` signs
everyone out and makes stored uploads unreadable.** Uploads themselves are purged per each
user's retention setting.

## 2. HTTPS

Serve CrossPaths over HTTPS only. Browsers need it for installable web apps, service workers
and geolocation, and the data is location-related. The container listens on plain HTTP port
8787; terminate TLS in front of it with any of:

- a reverse proxy on the host (Caddy, nginx, Traefik) with Let's Encrypt. With Caddy, a
  `Caddyfile` of `crosspaths.example.com { reverse_proxy 127.0.0.1:8787 }` is enough;
- your cloud provider's load balancer;
- a tunnel (e.g. Cloudflare Tunnel) if the host has no public IP.

With a reverse proxy on the same host, publish the port on localhost only
(`BIND=127.0.0.1` in `.env`) so plain HTTP isn't reachable from outside.
Set `PUBLIC_URL` to your HTTPS address so invite links always use it (without it, the proxy must
send `X-Forwarded-Proto: https`). Set `INVITE_CODE`, and `ALLOW_REGISTRATION=false` once everyone has joined.

### The Android/iOS app: a backup address, switching automatically

The app can hold two addresses of the same server (for example a main domain and a backup
domain or tunnel) and pick the one that works. In the app: **Account → Server addresses**,
fill in the server address and optionally the backup address, **Switch automatically** on.
**Test** checks both.

The app uses the main address whenever it answers and the backup otherwise, re-checking when it
opens, when you come back to it, and whenever the server can't be reached. Both addresses must
be the same server: the app compares the `instance` value from `/api/config` and won't switch
to an address that turns out to be a different server, so your sign-in is never sent anywhere
else.

## 3. Updating

Check what version is running: open `https://<your-domain>/api/config` — it shows a `version`
field. Compare that against `CHANGELOG.md` to see what's new.

**Most updates (Python code, the web app, anything except `requirements.txt`):**
1. Replace the changed files in the deploy folder (copy individual files, or extract a fresh
   copy over the top; this overwrites code but leaves `.env` and `data/` untouched).
2. `docker compose restart` (no rebuild needed). The container mounts `server/`,
   `crosspaths/`, `wsgi.py` and `VERSION` read-only from the folder, so a restart alone picks
   up the new files.
3. Reload `/api/config` and confirm the version number changed.

**Only rebuild when `requirements.txt` or the `Dockerfile` changes:**
```
docker compose build --no-cache
docker compose up -d
```

Never delete or overwrite `data/`.

## 4. Settings you'll likely touch (`.env`)

- `INVITE_CODE`, `ALLOW_REGISTRATION=false` once everyone has joined
- `PUBLIC_URL`: the HTTPS address people open, used in invite links; `BIND=127.0.0.1` behind a
  reverse proxy on the same host
- `LIMIT_*`, `CHECK_INVITE_DAYS`: daily limits per person, and how long an unanswered check stays open
- `MAP_STYLE_URL` if you'd rather use MapTiler / Stadia (key in the URL)
- `MAX_UPLOAD_MB`: the whole JSON is parsed in RAM (~5-10x file size). Raise it only with more
  RAM (and raise `mem_limit` in `docker-compose.yml` to match).

After editing `.env`: `docker compose up -d` (recreates the container with the new values).

## 5. Known limits

- Very large `Records.json` files (hundreds of MB) won't fit: ask the user to trim to a shorter date range.
- Single-node SQLite: fine for tens of users, not thousands. Run one instance only; don't scale
  the container horizontally.
