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
| `ENCRYPTION_KEY` | **Cannot be rotated yet.** Every encrypted field and blind index (D-056, D-135) uses this one key (`v1:` prefix). | Changing it makes those fields unreadable. Rotation needs older keys by version plus a re-encrypt job (`FieldCipher`, ticketed). Until then: keep it only in the environment secrets, and treat a leak as an incident. |

After any rotation caused by a leak: search the logs and the repository history for the old value (the CI "Secret scan" job runs
gitleaks over the full history on every push) and make sure it is not still somewhere it can be read.
