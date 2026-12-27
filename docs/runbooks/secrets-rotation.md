# Secrets rotation

When: a secret leaked or may have (laptop lost, pasted into a chat or a log, a provider reports exposure), a person with
access leaves, or once a year. Secrets live only in the GitHub Environments (`staging`, `production`) as the
`STAGING_APP_ENV` / `PROD_APP_ENV` blocks and the separate deploy secrets (`deploy.md`, `release.md`). Never in the repo.

**General procedure:** create the new value at the provider → replace the line in the environment's `*_APP_ENV` secret
→ redeploy (staging: Actions → Deploy staging with the current tag; production: Actions → Release with the current
version, same images) → check `/health/ready` and one login → revoke the old value at the provider → note the date and
the reason in the incident log (`incident.md`) if it was a leak.

| Secret | Effect of rotating | Notes |
| --- | --- | --- |
| `JWT_SECRET`, `JWT_PORTAL_SECRET`, `ADMIN_JWT_SECRET` | Access tokens of that realm stop working (401 AUTH-003, which the apps do not refresh on): open tabs show errors until they are reloaded. A reload signs the user straight back in — refresh tokens are opaque, hashed in the DB and not signed with the secret — so nobody has to log in again. | Generate with `openssl rand -base64 48`; the three must differ (boot refuses otherwise). |
| Sessions (after a suspected account takeover) | — | Revoke the refresh tokens: an office user's are all revoked by a password reset or change (other devices are signed out); for a whole realm, delete its session / refresh-token rows with the migrator role. Access tokens already issued stay valid up to 15 minutes; for an immediate cut-off also deactivate the user (checked on every request). |
| `DATABASE_URL` (app role) | Brief reconnect on redeploy. | `ALTER ROLE nexlegtiq_app PASSWORD '…'` with the migrator role, then update the URL. Migrator: `STAGING_MIGRATE_DATABASE_URL` / its prod twin. |
| `REDIS_URL` | Queued jobs survive; in-flight rate-limit counters reset. | Rotate the password at the provider. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Presigned links already handed out stop working early (document links live 5 minutes, export links 15). | Create the new key pair before deleting the old one. |
| `OPENAI_API_KEY`, `GEMINI_API_KEY`, `PERPLEXITY_API_KEY` | None for users. | Check the provider's usage page for spend you did not cause. |
| `RESEND_API_KEY` / `SMTP_PASSWORD` | Mail in the queue retries after the redeploy. | — |
| SSH deploy keys (`*_SSH_KEY`) | None. | New key pair, add the public key on the host, update the secret, remove the old public key. |
| `ENCRYPTION_KEY` | None for users when done in order: values are read with the key their `v<n>:` prefix names (D-270). | **Never just replace it** — follow "Rotating ENCRYPTION_KEY" below; a key removed too early makes fields unreadable. |

## Rotating ENCRYPTION_KEY (D-270)

The field cipher encrypts national and tax ids, party notes, confidential file notes and MFA secrets, and derives the
blind indexes (D-135) from the same key. Every value carries the version of the key it was written with (`v1:`, `v2:`…).

1. Generate the new key: `openssl rand -hex 32`. Keep the old one at hand — it is still needed until step 4.
2. In the environment's `*_APP_ENV` secret: `ENCRYPTION_KEY=<new>`, `ENCRYPTION_KEY_VERSION=<old version + 1>`,
   `ENCRYPTION_RETIRED_KEYS=<old version>:<old key>` (comma-separate older ones if a rotation is still unfinished).
   Redeploy, and wait until **every** container (both API containers and the worker) runs the new env: until then an
   old one still writes with the old key. New writes now use the new key; everything stored keeps reading with the old.
3. Re-encrypt: from the environment's deploy directory (`/opt/nexlegtiq/<env>`), run
   `docker compose exec worker node --enable-source-maps rotate-encryption.js` (locally:
   `pnpm nx run backend-api:rotate-encryption`). It moves every office in its own transaction (clients, parties, confidential
   notes, portal messages, users' MFA secrets) and recomputes the blind
   indexes, then the platform admins' MFA secrets, and writes one `ENCRYPTION_KEY_ROTATED` row with the counts to the
   platform audit log (no admin: an operator action — note who ran it in the incident log after a leak). Safe to run
   again: an interrupted run continues, and a row someone edited during the run is left for the next run, never
   overwritten. Searches by national or tax id and the conflict check keep working meanwhile (they try every key). If
   it stops with an error, the offices before it are done; fix the cause (usually a value from a key no longer listed)
   and run it again.
4. When a second run reports all counts 0, empty `ENCRYPTION_RETIRED_KEYS` and redeploy. Only now is the old key no
   longer needed: destroy every copy of it (after a leak) or archive it offline (routine rotation). Backups taken
   before step 3 still need it: restoring one means putting it back in `ENCRYPTION_RETIRED_KEYS` and running step 3.

After any rotation caused by a leak: search the logs and the repository history for the old value (the CI "Secret scan" job runs
gitleaks over the full history on every push) and make sure it is not still somewhere it can be read.
