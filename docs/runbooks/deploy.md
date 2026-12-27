# Deploy runbook — staging (D-020, D-103)

Every green CI run on `develop` builds three images, pushes them to GHCR and rolls them out on the staging host:

```
ci.yml (lint · typecheck · test · build · secret scan)
  └─ deploy-staging.yml
       images:  ghcr.io/<owner>/nexlegtiq/backend-api:<sha>          (API)
                ghcr.io/<owner>/nexlegtiq/backend-api-worker:<sha>   (worker: API image + Tesseract ara+eng, poppler; D-139)
                ghcr.io/<owner>/nexlegtiq/backend-api-migrate:<sha>  (prisma migrate deploy + plan seed)
       deploy:  scp infra/staging/{compose.yml,Caddyfile,deploy.sh} → render app.env + migrate.env from secrets
                → deploy.sh: pull → migrate (migrator role) → up --wait → /health/ready smoke test
```

The host only needs Docker and SSH. Postgres 17 + pgvector, Redis and the bucket are managed services; the SPAs are on
Cloudflare Pages. Providers (D-294, all in the EU per D-021): **Hetzner** CPX21 in Falkenstein (host), **Neon** Frankfurt
(Postgres 17 + pgvector), **Upstash** EU (Redis, fixed plan), **Cloudflare R2** with the EU jurisdiction (documents),
**Resend** in eu-west-1 (email), Cloudflare Registrar/DNS/Pages/Access. Host names, on one registrable domain (D-089):
`staging.api.<domain>` (API, DNS only), `staging.app.`, `staging.portal.`, `staging.admin.` (Pages). These names are
two levels deep, which Cloudflare's free Universal SSL certificate does not cover: that is fine here because the API
record is DNS only (Caddy gets its own Let's Encrypt certificate) and each Pages custom domain gets its own certificate.
Never turn on the orange-cloud proxy for a two-level name without an Advanced Certificate (paid).

## First setup (once)

1. **Managed services** — Postgres 17 with `vector`, `pg_trgm`, `unaccent`, `citext` (Neon project in Frankfurt); run
   `docs/runbooks/db-roles.sql` as the admin and set passwords for `nexlegtiq_migrator` and `nexlegtiq_app`. Both URLs use
   Neon's **direct** host (not `-pooler`). A Redis with TLS (Upstash EU, **fixed** plan: BullMQ issues commands even
   when idle). A Resend domain in eu-west-1 with its DNS records on Cloudflare. In R2, create the bucket with the EU
   jurisdiction (the S3 endpoint is then `https://<account-id>.eu.r2.cloudflarestorage.com`). A private bucket
   (`nexlegtiq-documents-staging`) with an access key limited to it, and a **CORS rule** letting the office app read
   document previews (D-143): `GET`, `HEAD` from the office-app origin(s) only (the Pages domain and its custom domain),
   headers `*`, max age 3600 — never `*` as an origin. Without it the preview drawer shows "download failed" while
   downloads still work.
2. **Host** — a VPS with ≥ 4 GB RAM (Hetzner CPX21, Falkenstein, Ubuntu LTS; a Hetzner Cloud Firewall with 22/80/443 in) (ClamAV alone needs ~1.5 GB), Docker Engine + compose plugin, ports 80/443 open,
   everything else closed. Create a `deploy` user in the `docker` group, allow only key login, and
   `sudo install -d -o deploy -m 700 /opt/nexlegtiq/staging`. Point `STAGING_API_DOMAIN` (DNS A/AAAA, **DNS only** — grey cloud in Cloudflare, never
   proxied: Caddy must see client IPs, `TRUST_PROXY_HOPS=1`) at it.
3. **Deploy key** — `ssh-keygen -t ed25519 -C deploy-staging -f deploy-staging` on your machine; the public key goes into
   `~deploy/.ssh/authorized_keys`, the private key into the secret below. Host key: `ssh-keyscan -t ed25519 <host>`,
   checked against the provider console's fingerprint.
4. **GitHub → Settings → Environments → `staging`** (restrict to the `develop` branch):
   - secrets: `STAGING_SSH_KEY` (private key), `STAGING_SSH_KNOWN_HOSTS` (the keyscan line), `STAGING_APP_ENV` (the
     filled-in `infra/staging/app.env.example`; `OFFICE_APP_URL` must be the office SPA's exact origin — scheme and
     host as the browser shows them — or every office refresh answers 403, D-268), `STAGING_MIGRATE_DATABASE_URL`
     (the migrator role's URL, TLS);
   - variables: `STAGING_SSH_TARGET` (`deploy@<host>`), `STAGING_API_DOMAIN` (`staging.api.<domain>`),
     `STAGING_ALLOWED_IPS` (CIDRs separated by spaces — the office, your home, testers; everyone else gets 403).
5. **Repository variable** `STAGING_DEPLOY=true` switches the deploy job on (images are built either way).
6. **SPAs** — Cloudflare Pages Git integration, one project per app (office-app first): build command
   `pnpm nx build office-app`, output `apps/office-app/dist`, production branch `develop`, env `VITE_API_URL=https://<STAGING_API_DOMAIN>`;
   Pages builds a preview per PR by itself. Put the Pages domains behind Cloudflare Access (email one-time PIN) so
   staging is not public, and list them in `CORS_ORIGINS`. When the SPA's Content-Security-Policy is set (Pages
   `_headers`), it must allow the document preview (D-143): `img-src 'self' blob:` (images are shown from object URLs),
   `worker-src 'self'` (pdf.js's worker is one of the app's own assets) and the bucket's origin in `connect-src` (the app
   fetches the bytes through the presigned link). Voice notes (D-291) need `media-src 'self' blob:` plus the bucket's
   origin (playback), and a `Permissions-Policy`, if one is set, must have `microphone=(self)` (recording).
7. **Platform admin** (D-145) — set `ADMIN_JWT_SECRET` (≥ 32 random characters, not `JWT_SECRET`) and, ideally,
   `ADMIN_IP_ALLOWLIST` in the app env; then, from your machine with the migrator's `DATABASE_URL`:
   `ADMIN_EMAIL=you@… ADMIN_NAME="…" pnpm nx run backend-api:create-admin` — it prints a first password once; sign in to
   the admin panel and scan the authenticator QR code **within a day** (later, re-create the admin); keep the ten recovery
   codes offline. Run it in an interactive terminal on your machine (never in CI or on the host): the password is printed.
   Set `ADMIN_ORIGINS` to the admin panel's https origin (and add it to `CORS_ORIGINS`).
8. **Reference data** — the migrate job seeds the plans (create-only). Demo data is never seeded in production:
   `seed-demo` refuses `NODE_ENV=production` unless `SEED_DEMO=true`, and even then refuses a database that holds any
   office but the demo one (D-175). For a sales demo, use a **separate demo deployment** with its own database: set
   `SEED_DEMO=true` and `DEMO_PASSWORD`, run `seed-demo`; rebuild it with `demo-reset` using the migration (owner)
   database URL, since the app role may not delete audit rows.
9. **Voice note transcription** (D-298) — off until the DPA lists Google Speech-to-Text and the beta offices were told
   (legal-facts.md). Then, in a Google Cloud project: enable the Speech-to-Text API, **leave data logging off** (Speech-to-Text
   → Data logging: it is off by default; switching it on lets Google keep the audio, which the legal texts rule out), and
   create an API key restricted to the Speech-to-Text API that may call it in that project. Set `SPEECH_PROVIDER=google`,
   `GOOGLE_SPEECH_CREDENTIALS`, `GOOGLE_SPEECH_PROJECT`, keep `GOOGLE_SPEECH_ENDPOINT=https://eu-speech.googleapis.com` and
   `GOOGLE_SPEECH_LOCATION=eu`. The worker image has ffmpeg. Offices still opt in themselves (Settings → Defaults), on a
   plan with the `transcription` flag and minutes.

## Normal deploy

Merge to `develop`. Watch Actions → CI → *Deploy staging*. The run fails (and the old containers keep running if
`up` never started) when the migration, the health checks or the `/health/ready` smoke test fail. On the host,
`/opt/nexlegtiq/staging/deployed-tag` holds the running SHA and `previous-tag` the one before. A green rollout sets the
commit status `staging/deployed` on the images' SHA: production releases only commits that carry it (D-225).

## Rollback

Actions → **Deploy staging** → *Run workflow* on `develop` with `tag` = the previous SHA (`previous-tag` on the host, or
any green develop commit). No image is built; the old images are pulled and started. By hand on the host:
`API_DOMAIN=… STAGING_ALLOWED_IPS='…' sh /opt/nexlegtiq/staging/deploy.sh ghcr.io/<owner>/nexlegtiq <sha>`
(after `docker login ghcr.io` if the packages are private).

Migrations are forward-only: rolling back the image does **not** undo a migration. That is safe as long as migrations
follow expand/contract (ops-security.md) — an old image never meets a schema it cannot read. A migration that breaks
that rule needs a database restore (backups runbook) instead.

## Troubleshooting

- `docker compose logs -f api worker` in `/opt/nexlegtiq/staging`; the boot error names every invalid variable (never
  its value).
- `docker compose run --rm migrate` re-runs migrations + plan seed alone.
- The ClamAV container needs a few minutes on first start (signature download); `up --wait` allows 10 minutes.

Production releases (tags on `main`): [release.md](release.md) (D-225); backups: [backups.md](backups.md) (D-141).

## Not covered yet

Sentry releases (monitoring story), provisioning as code (Terraform for VPS/DNS/bucket — waits for the provider choice, D-103).
