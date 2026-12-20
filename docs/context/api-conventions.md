# API Conventions & Endpoint Map

> Source: "Complete API Documentation", Dev Guidelines, Flow Charts. Resolutions: D-013, D-014, D-019.

## Shape
- Base `/api/v1`; Swagger UI `/api/docs` (on by default outside production, off in production unless `SWAGGER_ENABLED=true`);
  OpenAPI JSON `/api/docs-json`.
- Resources plural kebab-case; tenant from token, never from path.
- JSON camelCase; dates ISO-8601 UTC (`timestamptz`); money as decimal strings + `currency`.
- Envelope (always):
```json
{ "success": true, "data": {}, "meta": { "timestamp": "…", "requestId": "…",
  "pagination": { "page": 1, "limit": 20, "total": 0, "totalPages": 0, "hasMore": false } } }
{ "success": false, "error": { "code": "VAL-001", "message": "…", "details": [{ "field": "title", "message": "…" }] },
  "meta": { "timestamp": "…", "requestId": "…" } }
```
- A detail may carry `params` (string values) with facts for the UI, e.g. the conflicting session of BIZ-004 (D-116).
- Pagination `?page=1&limit=20` (max 100); cursor (`?cursor=`) for timeline/audit/notifications.
  Sorting `?sort=createdAt:desc,priority:asc` (allow-listed fields). Filters as query params validated by `XQuerySchema`;
  a multi-value filter is comma-separated (`?fileType=NDA_REVIEW,RENTAL_AGREEMENT`, D-113).
- Async work → `202 { jobId, status }`; poll `GET /jobs/:id` or listen to WS.
- `error.message` is an English developer message; the FE maps `code` → i18n key `errors.<CODE>`.
- Idempotency: `Idempotency-Key` header honored on POST create endpoints for uploads, invoices, sessions (uploads: a unique key per uploader on the document, D-126; invoices: not built yet; sessions ship without it, D-116).

## Error codes
AUTH-001 invalid credentials · 002 token expired · 003 token invalid · 004 refresh expired · 005 refresh invalid ·
006 user inactive · 007 locked · 008 MFA required · 009 MFA invalid · 010 email not verified
AUTH-100 permission denied · 101 insufficient role · 102 plan feature not available · 103 quota exceeded · 104 subscription ended (office read-only, D-122) · 105 office deletion scheduled (office read-only, D-251)
VAL-001 invalid input · 002 email · 003 phone · 004 date · 005 file type · 006 file too large · 007 required
RES-001 not found (incl. cross-tenant) · 002 already exists · 003 conflict/version · 004 deleted
BIZ-001 last office manager · 002 case already closed · 003 open tasks block close · 004 session conflict ·
005 retainer insufficient · 006 invoice immutable · 007 file archived · 008 user limit reached · 009 party conflict of interest · 010 client has open files · 011 court or judge still referenced · 012 session not scheduled (cancelled or held) · 013 folder not empty · 014 system folder is fixed · 015 document not scanned clean yet (scanning or failed) · 016 document has not failed (nothing to retry) · 017 conflict already resolved · 018 last client of a file · 019 file needs a responsible lawyer (D-140) · 020 document has no text to summarise (D-148) · 027 client upload limit reached · 028 client upload already reviewed (D-187) · 029 court report already resolved (D-266) · 030 portal conversation closed (or its client can no longer read it) · 031 conversation can be closed only on a closed file, reopened only on an open one (D-280)
AI-001 provider unavailable (also: legal research switched off, D-256) · 002 rate limited · 003 input too large · 004 output invalid · 005 AI disabled for office
STO-001 upload failed · 002 download failed · 003 delete failed · 004 malware detected
EXT-001 email provider · 002 OCR provider
RATE-001 rate limit · SYS-001 internal · SYS-002 service unavailable (readiness check failed, 503) · DB-001 database
Canonical list in code: `packages/shared-types/src/api/error-codes.ts`; HTTP status per code: `apps/backend-api/src/common/errors/error-catalog.ts`.
Prisma mapping: P2002 → 409 RES-002, P2025 → 404 RES-001, P2034 → 409 RES-003, a `lock_timeout` wait (PostgreSQL 55P03, D-251) → 409 RES-003, else 500 DB-001.
HTTP status per code and framework-error mapping: D-075. A `ZodError` thrown by server code (not the request pipe) is 500 SYS-001.
Request ids: D-076.

## Rate limits (Redis, per ip+user; shared by every API container, per container while Redis is down — D-269)
default 100/min · `/auth/login|register|forgot-password|reset-password` and `users/me/password` 5/min · `/auth/verify-email` 10/min · `/auth/resend-verification` 3/min · `/auth/refresh` 30/min ·
uploads 20/min ·
`/ai/*` 20/min (plus plan quota) · search 60/min. Headers `X-RateLimit-Limit|Remaining|Reset`, `Retry-After`.

## Endpoint map (MVP)
**auth**: POST `auth/register` (office signup, 201 + session like login) · POST `auth/login` · POST `auth/refresh` · POST `auth/logout` ·
POST `auth/forgot-password` (always 200) · POST `auth/reset-password` (204; 410 RES-004 for an invalid/used/expired link, D-086) · POST `auth/verify-email` (204; 410 RES-004 for an invalid/used/expired link) · POST `auth/resend-verification` (always 202, D-085) · POST `auth/accept-invite` (201 + session like login; 410 RES-004 for an invalid/used/revoked/expired link, D-134) ·
POST `auth/invites/preview` (`{token}` in the body, never in a URL; same 410)
**users**: GET/PATCH `users/me` (own name, phone, language, time zone, digits; D-146) · POST/DELETE `users/me/avatar` (PNG/JPEG ≤ 2 MB, 10/min) · GET `users/directory` (active colleagues' name and role for pickers; roles that create cases, tasks or sessions, D-123) · POST `users/me/password` (204; wrong current password → 400 VAL-001, D-086) · GET `users` (office team) · POST `users/invite` (one person; 409 RES-002 email taken or already invited, 422 BIZ-008 plan full, D-134) ·
GET `users/invitations` · POST `users/invitations/:id/resend` · DELETE `users/invitations/:id` (204) · PATCH `users/:id/role` · POST `users/:id/deactivate` (with reassignment) ·
POST `users/:id/reactivate` (seat check, BIZ-008) · GET `users/:id/open-files` — D-124
**offices**: GET/PATCH `offices/me` · GET/PATCH `offices/me/settings` (`manage:office`, D-125) · GET `offices/me/subscription` (every office user, D-122) ·
GET `offices/me/statistics` · POST `offices/me/export` (202) · GET/POST `offices/me/delete-request` (password + MFA code re-auth; 409 RES-003 when scheduled) · POST `offices/me/delete-request/cancel` (D-251)
**clients**: CRUD `clients` (+ `?search, clientType, sort`) · `clients/:id/contacts` CRUD · GET `clients/:id/files` ·
GET `clients/:id/invoices` · `clients/:id/notes` · portal access (D-158): POST `clients/:id/portal-invitations` `{email, contactPersonId?}` · DELETE `clients/:id/portal-invitations/:invitationId` · GET `clients/:id/portal-users` · DELETE `clients/:id/portal-users/:accessId`
**cases** (legal files): POST/GET `cases` (`?status, fileType, priority, scope=mine|all, search, clientId, sort`) · GET/PATCH/DELETE `cases/:id` ·
GET/POST `cases/:id/clients`, PATCH (`{isPrimary: true}`)/DELETE `cases/:id/clients/:clientId` (last client → 422 BIZ-018) · GET/POST `cases/:id/team`, PATCH (`{role}`)/DELETE `cases/:id/team/:userId` (the responsible lawyer cannot leave → 422 BIZ-019; D-140) · GET/POST `cases/:id/parties` (POST and PATCH return `{fileParty, conflicts[]}`), PATCH/DELETE `cases/:id/parties/:filePartyId` (D-135) · `cases/:id/witnesses` (+statements) ·
POST `cases/:id/close` (open tasks → 422 BIZ-003 unless `force`+`forceReason`; closed → BIZ-002) · POST `cases/:id/reopen|archive` (wrong status → 409 RES-003; archived → BIZ-007) · POST `cases/:id/reassign` (D-153) ·
GET `cases/:id/timeline?cursor&types&limit` (`{items, nextCursor, names}`, newest first; D-150) · GET/POST `cases/:id/notes`, PATCH/DELETE `cases/:id/notes/:noteId` (confidential ones for OM and the file people; author or OM/SL changes; D-154) · GET/POST `cases/:id/witnesses`, PATCH/DELETE `cases/:id/witnesses/:witnessId`, GET/POST `witnesses/:id/statements`, PATCH/DELETE `witnesses/:id/statements/:statementId` (never on the portal; D-163) · GET `cases/:id/audit` (`view:audit`; the file and rows naming it, `{items, nextCursor}`; D-180) · GET `audit?entityType,entityId,userId,action,from,to,cursor,limit` · GET `audit/export?format=csv` (≤ 10,000 rows, else 422 BIZ-025; audited) · GET `conflicts?resolved&fileId` · PATCH `conflicts/:id/resolve` (`{notes}`; already resolved → 422 BIZ-017) ·
GET `parties?search=` (reuse: Arabic-normalised name or exact national/tax id) · CRUD `task-templates`
**courts**: GET `courts?courtType&search` (active platform courts of the office's country, D-266) · GET `courts/:id` (any court the office sees, incl. its legacy own) · offices no longer write courts · POST `court-reports` `{name, city?, note?}` (missing court, `create:case|create:session`) · GET/POST `courts/:id/judges`, PATCH/DELETE `courts/:id/judges/:judgeId` · CRUD `prosecutors` (D-115) · GET `file-types` (active types and sub-types of the office's country, D-261)
**templates** (D-272): GET `templates?category&language&country&source=PLATFORM|OFFICE&search` (platform + own; `country` keeps any-country ones; every role that sees files) · GET `templates/:id` (with body) · POST `templates`, PATCH/DELETE `templates/:id` (own only, `edit:any:case`; a platform template → 403 AUTH-100; unknown merge field → 400 VAL-001 `params.field`) · POST `templates/:id/duplicate {nameAr?}` (copy into the office)
**sessions**: POST `sessions` (409 BIZ-004 unless `acknowledgeConflict`) · GET `sessions?from&to&lawyerId&fileId` (calendar) ·
GET/PATCH `sessions/:id` · POST `sessions/:id/cancel` · POST `sessions/:id/outcome` (outcome+minutes → optional AI) ·
GET `cases/:id/sessions?when=upcoming|past` · POST `sessions/reminders/:id/ack` (reminder engine) — D-116
**documents**: POST `documents` (multipart, fields before `file`: fileId, documentType, folderId?, sessionId?, isConfidential?; `Idempotency-Key`) → 202 `{documentId, versionNumber, status}` (413 VAL-006 > 50 MiB, 415 VAL-005 type, 403 AUTH-103 quota; D-126) ·
GET `cases/:id/documents?folderId|root&documentType&status&search&sort&page&limit` · GET/PATCH/DELETE `documents/:id` (D-128) · GET `documents/:id/download?version` →
`{downloadUrl, expiresIn: 300}` · POST `documents/:id/versions` (multipart: changeNote?, file → 202, D-126) · GET `documents/:id/versions` (newest first, D-126) · GET `documents/:id/text` ·
POST `documents/:id/share` / `unshare` · POST `documents/:id/ocr/retry` (FAILED only → 202, else 422 BIZ-016; D-132) · GET/POST `cases/:id/folders`,
PATCH/DELETE `cases/:id/folders/:folderId` (system folders fixed → 422 BIZ-014; non-empty → 422 BIZ-013) — D-119
**client uploads** (D-187): GET `cases/:id/client-uploads` (file readers; newest 200) · GET `client-uploads/:id/download` (PENDING_REVIEW only; 5-minute link, audited) · POST `client-uploads/:id/accept` `{documentType, folderId?, name?}` (`upload:document`; into the Client Uploads folder by default → a PROCESSING Document) · POST `client-uploads/:id/reject` `{reason}` (shown to the client; object deleted) — once (422 BIZ-028), only after a clean scan (BIZ-015)
**portal messages** (D-280, `message:portal` + file readers): GET `cases/:id/portal-threads` (latest first, `unreadCount` of client messages) · GET `cases/:id/portal-threads/:threadId/messages?cursor&limit` (`{thread, items, nextCursor}`, newest first, ≤ 50) · POST `…/:threadId/messages` `{body}` (≤ 4000 chars; open thread, file not archived; 422 BIZ-030 closed, BIZ-007 archived; reading the client's messages) · POST `…/:threadId/read` (`{count}`) · POST `…/:threadId/close` (file CLOSED/ARCHIVED, else 422 BIZ-031) · POST `…/:threadId/reopen` (file open again). Realtime `portal.message` `{threadId, fileId}` to the file's responsible lawyer and the office writers of the thread.
**tasks**: CRUD `tasks` (`?fileId, assignee=me|<userId>, status, priority, dueFrom, dueBefore, overdue`, page/limit) · PATCH `tasks/:id/status` · PATCH `tasks/reorder` (204) · CRUD `task-templates` (`manage:office`; applied to new files, D-156) · POST `tasks/bulk-assign` (200 `{updated}`) — D-098
**billing**: CRUD `time-entries` (`?fileId,userId,from,to,billable,invoiced`; own entries unless OM/SL) · GET `time-entries/timer` · POST `time-entries/timer/start|stop` · GET `cases/:id/time-totals` (D-152) · POST `invoices` (from time entries, `fileId?` null=consolidated) ·
GET `invoices` (`?status,clientId,fileId,from,to,sort,page,limit`; `view:all|assigned:invoices`) · GET `invoices/:id` · PATCH/DELETE `invoices/:id` (DRAFT only, else 422 BIZ-006) · POST `invoices/:id/send` (assigns the number; `generate:invoice`) · POST `invoices/:id/mark-paid` `{paidAt, method, reference?}` (`mark:invoice:paid`; SENT/OVERDUE only) · POST `invoices/:id/void` (SENT/OVERDUE; frees the entries) · mixed currencies → 422 BIZ-021 (MVP-91, D-162) · GET `cases/:id/retainer` (balance + ledger) · POST `cases/:id/retainer/deposit` `{amount, paidAt, method, reference?}` (`mark:invoice:paid`) · `mark-paid` with `method: RETAINER` pays a per-file invoice in full from its retainer (short → 422 BIZ-005; D-176) · POST `invoices/:id/share` / `unshare` (`generate:invoice`; SENT/OVERDUE/PAID only, else 422 BIZ-006; D-188) · GET `invoices/:id/pdf`
**search**: GET `search?q&type=all|names|cases|clients|documents|parties|tasks&limit` (grouped; `names` = all but documents, the first of two steps, D-240)
**ai**: POST `ai/summaries` `{sourceType, sourceId, language}` → 200 with the stored summary of the current version, else 202 (the same request while queued joins its job; 422 BIZ-015 not ready, STO-004 quarantined, BIZ-020 no text; 403 AI-005; 20/min; D-148) · GET `ai/summaries?sourceType&sourceId` (newest per language of the current version) · POST `ai/research` `{question, language, jurisdiction?}` → 202, or 200 for the same question within the cache time (503 AI-001 while the platform switch is off; 20/min; D-256) · GET `ai/research/:jobId` (the caller's own job, kept 24 h, else 404) · GET `jobs/:id` · GET `ai/usage` `{used, quota, remaining, resetsAt}` (`use:ai`, D-144)
**notifications**: GET `notifications?cursor&unread&limit` (`{items, nextCursor}`, own only) · GET `notifications/unread-count` (`{count}`) · POST `notifications/:id/read` (someone else's → 404) · POST `notifications/read-all` (`{count}`; D-149) · GET/PATCH `notifications/preferences` (per category: `inApp`, `email` where one exists; D-146)
**dashboard**: GET `dashboard` (role-aware KPIs, today's hearings, 7-day deadlines, recent activity on my files; OM/SL team workload — D-151)
**audit**: GET `audit?entityType&entityId&userId&from&to` · GET `audit/export`
**portal** (`/api/v1/portal`, portal realm; auth is built, D-158): POST `auth/login|refresh|logout|forgot-password|reset-password` (refresh/logout: cookie `nlq_prt` + Origin + X-Requested-With) · POST `auth/invites/preview` `{token}` · POST `auth/accept-invite` `{token, fullName, password, acceptTerms, acceptPrivacy}` (an address that already has an account gives its existing password) · GET `auth/me`. Realm off (no `JWT_PORTAL_SECRET`) → 404. Data routes (D-186; portal-only shapes, every office the account may enter, anything else 404): GET `files` (`[{id, officeId, officeName, fileNumber, title, status, lawyerName, nextHearing}]`) · GET `files/:id` (+ `timeline: [{eventType, occurredAt}]`, the newest 100 public kinds) · GET `files/:id/documents` (shared and scanned clean) · GET `documents/:id/download` (5-minute link, audited DOWNLOAD with `clientUserId`) ·
POST `files/:id/uploads` (multipart `file`, 10/min → 202 SCANNING; the grant client's unreviewed uploads ≤ 250 MiB, else 422 BIZ-027; D-187) · GET `files/:id/uploads` (own client's uploads, status and rejection reason) · GET `invoices` (shared, issued invoices of the grant client; D-188) · GET `invoices/:id/pdf` (200 link / 202 rendering, audited with `clientUserId`) · GET `files/:id/messages?cursor&limit` (own conversation; `thread` null before the first message) · POST `files/:id/messages` `{body}` (20/min; creates the thread; 422 BIZ-030 closed) · POST `files/:id/messages/read` · GET `messages/unread-count` (D-280)
**admin auth** (D-145, public + realm guard): POST `admin/auth/login` `{email, password, code?|recoveryCode?}` (401 AUTH-008 without a code — detail `mfaEnrollment` when not set up; AUTH-009 wrong code) · POST `admin/auth/enroll` `{email, password}` → `{otpauthUri, secret}` · POST `admin/auth/enroll/confirm` `{email, password, code}` → 201 session + `recoveryCodes` once · POST `admin/auth/refresh|logout` (cookie `nlq_admin_rt` + Origin + X-Requested-With) · GET `admin/auth/me`. Realm off (no `ADMIN_JWT_SECRET`) → 404; outside `ADMIN_IP_ALLOWLIST` → 403 AUTH-100.
**exports**: POST `offices/me/export` (`export:office`; 202, one at a time) · GET `offices/me/exports` · GET `offices/me/exports/:id/download` (15-minute link; not ready/failed/expired → 422 BIZ-026) · GET `users/me/export` (own data; D-184)

**admin** (`/api/v1/admin`, platform realm + MFA): offices list/detail/suspend · POST `admin/offices/:id/deletion/cancel|reschedule` (reason required; reschedule only earlier, D-251) · GET/POST `admin/courts?jurisdiction&courtType&search`, PATCH `admin/courts/:id` (platform courts, `isActive`) · GET `admin/office-courts?search` · POST `admin/office-courts/:id/replace {courtId}` (same country; re-points files, sessions, judges) · POST `admin/office-courts/:id/promote {nameEn?}` · GET `admin/court-reports?status` · POST `admin/court-reports/:id/add` (court body) | `/dismiss {reason?}` (once: 422 BIZ-029; reporter notified) (D-266) · GET `admin/file-types?jurisdiction`, POST `admin/file-types`, PATCH `admin/file-types/:id`, POST `admin/file-types/:id/sub-types`, PATCH `admin/file-sub-types/:id` (code and number code fixed; no delete — deactivate; duplicate → 409 RES-002; D-261) · GET/POST `admin/templates?category&language&country&search`, GET/PATCH/DELETE `admin/templates/:id` (platform templates; offices keep their copies; D-272) · GET/POST `admin/plans`, PATCH/DELETE `admin/plans/:id` (code fixed; a plan any subscription used → 422 BIZ-022) · POST `admin/offices/:id/subscription` `{action: CHANGE_PLAN|EXTEND_PERIOD|SET_TRIAL, planId|until, reason?}` (trial on a paid subscription → 422 BIZ-023; D-173) · GET/POST `admin/offices/:id/payments` `{amount, currency, method: CASH|BANK_TRANSFER|OTHER, reference?, paidAt, emailOffice}` (numbered receipt `RCT-{YEAR}-{SEQ:4}`, emailed as a PDF; never changes the subscription) · POST `admin/payments/:id/void` `{reason}` (already voided → 422 BIZ-024) · GET `admin/payments/:id/receipt?language=` (200 link / 202 rendering; D-174) ·
usage (AI, storage) · platform audit
**health** (not under the `/api/v1` prefix): GET `/health` (liveness) · GET `/health/ready` (checks registered in
`ReadinessRegistry` by the db/redis/storage modules; 503 SYS-002 naming failed checks) · GET `/metrics` on its own internal
port `METRICS_PORT` (never published)

## WebSocket
socket.io `/ws`, `auth: { token }`; server joins `office:{officeId}` + `user:{userId}` (portal: `client:{clientUserId}`).
Payload: `{ type, occurredAt, data }`. Never broadcast tenant data to a room other than its office.
