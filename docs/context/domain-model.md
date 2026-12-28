# Domain Model (canonical)

> Source: Notion "ENTITY MODELS" (34 entities) + fixes from `decisions/` (D-015…D-039).
> Conventions: UUID v7 ids; `createdAt`, `updatedAt` on every table; `deletedAt` soft delete on user-facing
> records (files, clients, documents, tasks); enums UPPER_SNAKE; money `Decimal(14,2)` + `currency`;
> **every tenant-owned table has `officeId` (non-null)** — marked 🔒. `officeId?` = nullable for global reference rows.

## Tenancy & identity
- **Office** — name, registrationNumber, taxId, phone, email, address, website, `jurisdiction: Jurisdiction`
  (default PALESTINE), `accountType: SOLO|FIRM|CORPORATE` (signup, D-083), `defaultLanguage: AR|EN|BILINGUAL`, `currency` (ISO), `timezone` (default Asia/Hebron),
  `isActive`. Settings live in **OfficeSettings** 🔒 (typed columns, not key/value): courtReminderDays int[] (7,3,1),
  taskReminderDays, defaultBillingRate, defaultBillingMethod, taxRatePercent, enableAI, enableOCR, enableVisionOcr (D-142), enableTranscription (D-298),
  fileNumberFormat, sessionIdleMinutes, auditRetentionDays (≥365).
- **Plan** (platform; limits incl. `ocrPagesMonthly`, the Google Vision page budget, D-142) / **Subscription** 🔒 — D-005.
- **PlatformPayment** 🔒 (a manual payment to the platform with its `RCT-{YEAR}-{SEQ:4}` receipt; voided, never deleted) / **ReceiptNumberSequence** (platform, per year) — D-174.
- **User** 🔒 — fullName, email (citext, unique global D-032), passwordHash, `role: Role`, phone, avatarUrl, isActive,
  lastLoginAt, emailVerifiedAt? (signup verification, D-083), uiLanguage, timezone (own; reminder emails only, D-146), digitStyle, notificationPrefs (JSON per category, D-146), mfaSecret? (encrypted), mfaEnabled.
  `Role` = OFFICE_MANAGER, SENIOR_LAWYER, LAWYER, PARALEGAL, ADMIN (office admin/finance), TRAINEE, EXTERNAL_COLLABORATOR.
- **PlatformAdmin** — separate table for the admin panel (not an office role); MFA required (TOTP secret encrypted,
  `mfaEnrolledAt`, `mfaLastStep`). With **PlatformSession**, **PlatformRecoveryCode** and **PlatformAuditLog** (append-only),
  all global — no officeId (D-145).
- **OfficeInvitation** 🔒 — email, role (any except OFFICE_MANAGER; SENIOR_LAWYER allowed), fullName? (D-134), tokenHash, status
  PENDING|ACCEPTED|EXPIRED|REVOKED, expiresAt (7d), invitedById, message.
- **RefreshToken**, **PasswordResetToken** (hashed, 1h, usedAt), **EmailVerificationToken** 🔒 (hashed, 7d, usedAt; D-083),
  **LoginAttempt** (email, ip, success, at).
- **CalendarFeed** 🔒 (one per user; token hashed, shown once; `includeTasks`, `includeClientNames`, fetch count; D-286).
- **LegalAcceptance** — userId|clientUserId, documentType TOS|PRIVACY|DPA, version, acceptedAt, ip.

## Clients & parties
- **Client** 🔒 — `clientType: INDIVIDUAL|CORPORATION|GOVERNMENT|NGO|PARTNERSHIP`, displayName, fullName?,
  companyName?, nationalId? (encrypted), taxId?, phone, email, address, industry, primaryLawyerId?, isActive.
- **ContactPerson** 🔒 — clientId, fullName, position, email, phone, isPrimary.
- **ClientUser** 🔒 (portal) — clientId, email, fullName, passwordHash?, isActive, lastLoginAt; **ClientInvitation** 🔒.
- **Party** 🔒 — isIndividual, fullName / companyName, nationalId? (encrypted), taxId?, address, phone,
  legalRepresentative, notes (encrypted), nationalIdIndex/taxIdIndex (blind indexes, also on Client; D-135). Reused across
  files for conflict checks.
- **FileParty** 🔒 — fileId, partyId, `partyType: PLAINTIFF|DEFENDANT|APPELLANT|RESPONDENT|THIRD_PARTY|GUARANTOR|
  SIGNATORY|INTERESTED_PARTY|PROSECUTION`, roleLabel (free text e.g. "Landlord"), joinedAt.
- **ConflictOfInterest** 🔒 — fileIdA, fileIdB, partyId, reason (`ADVERSE_ON_OTHER_FILE|CLIENT_ON_OTHER_FILE`), detectedAt, resolved, resolutionNotes, resolvedById.

## Legal files (cases)
- **LegalFile** 🔒 — fileNumber (`@@unique([officeId, fileNumber])`), title, description,
  fileType (a LegalFileType code of its jurisdiction — seeded: LITIGATION, CRIMINAL, CONTRACT_DRAFTING, LEGAL_ADVISORY,
  COMPLIANCE, CONFLICT_RESOLUTION, BUSINESS_SUPPORT, NDA_REVIEW, WILL_TRUST, COMPANY_FORMATION, RENTAL_AGREEMENT,
  EMPLOYMENT_CONTRACT; D-261), subTypeId?, legacySubType? (read-only free text),
  `status: OPEN|SUSPENDED|CLOSED|ARCHIVED`, `priority: LOW|MEDIUM|HIGH|URGENT`, openingDate, closingDate?,
  responsibleLawyerId, responsibleParalegalId?, courtId?, judgeId?, courtCaseNumber?, jurisdiction,
  `billingMethod: HOURLY|FIXED_FEE|RETAINER|CONTINGENCY`, hourlyRate?, fixedFee?, retainerBalance Decimal,
  (`retainerBalance` = the sum of the file's **RetainerEntry** 🔒 ledger: DEPOSIT / INVOICE_PAYMENT, signed, append-only — D-176)
  currency, isConfidential. courtId/judgeId: D-115 (a visible court, a judge of it). Its profile vector lives in
  **FileEmbedding** 🔒 and document passages in **DocumentChunk** 🔒 (vector(1536), HNSW cosine — D-271).
- **FileClient** 🔒 (fileId, clientId, isPrimary; exactly one primary, at least one client) · **FileTeamMember** 🔒 (fileId, userId, role; one RESPONSIBLE_LAWYER and at most one PARALEGAL per file, mirrored by `responsibleLawyerId` / `responsibleParalegalId` — D-140).
- **FileNumberSequence** 🔒 (officeId, year, typeCode, lastValue) — keyed by what the format shows (D-095).
- **FileNote** 🔒 — fileId?, clientId?, authorId, body, isConfidential (encrypted when confidential), pinned.
- **VoiceNote** 🔒 (D-291) — fileId, authorId, originalFilename, mimeType, sizeBytes, durationSeconds? (browser-measured),
  checksumSha256, storageKey, `status: SCANNING|READY|QUARANTINED|FAILED`, isConfidential,
  `transcriptStatus: NONE|PENDING|DONE|FAILED` with transcriptText?, transcriptLanguage?, transcriptErrorCode?,
  transcriptSeconds?, transcriptJobId?, transcribedAt?, transcriptEditedAt?/ById? and search vectors (D-298).
- **CaseTimelineEvent** 🔒 — fileId, `eventType` (FILE_OPENED, FILE_CLOSED, FILE_REOPENED, FILE_REASSIGNED,
  SESSION_CREATED, SESSION_UPDATED, DOCUMENT_UPLOADED, DOCUMENT_SHARED, TASK_COMPLETED, PARTY_ADDED,
  WITNESS_STATEMENT_ADDED, SUMMARY_GENERATED, INVOICE_SENT, INVOICE_PAID, …), sourceType, sourceId (uuid),
  occurredAt, actorId, payload JSON (i18n params — display text is rendered client-side, not stored).
- **TaskTemplate** 🔒 — name, fileType?, defaultTitle, defaultDescription, dueDaysAfterOpen, defaultAssigneeRole (file team
  role, null = responsible lawyer), isActive.

## Courts & hearings
- **LegalFileType** (global, per jurisdiction; D-261) — code (fixed), numberCode (`{TYPE}`, fixed), nameAr, nameEn,
  sortOrder, isActive; **LegalFileSubType** — of one type: nameAr, nameEn, sortOrder, isActive. Deactivated, never deleted.
- **Court** (officeId? — global or office) — nameAr, nameEn? (required on platform rows), `courtType: CourtType`
  (D-037), jurisdiction, city, address, phone, email, isActive. Unique: platform rows by (jurisdiction, nameEn), office rows by
  (officeId, jurisdiction, nameAr) (D-115). Platform rows are managed by the platform admin; office rows are read-only
  legacy, replaced or promoted by the admin (D-266).
- **CourtReport** 🔒 — reportedById, name, city?, note?, `status: PENDING|ADDED|DISMISSED`, courtId? (the platform court
  added), resolvedById? (platform admin), resolvedAt?, dismissReason? (D-266).
- **Judge** (officeId?) — courtId (a court visible to its office; never changes), fullName, isActive, notes.
- **PublicProsecutor** 🔒 — fullName, officeName, phone, email.
- **Session** 🔒 — fileId, courtId?, judgeId?, `sessionType: HEARING|MEDIATION|ARBITRATION|PRE_TRIAL|
  STATUS_CONFERENCE|APPEAL_HEARING|JUDGMENT_PRONOUNCEMENT`, startsAt (timestamptz), endsAt?, courtRoom,
  `outcome?: ADJOURNED|DECIDED|SETTLED|DISMISSED|POSTPONED`, nextSessionId?, minutes (text), isCancelled,
  cancellationReason?, reminderDays int[], attendingLawyerId, createdById. Derived status SCHEDULED/COMPLETED/CANCELLED
  (D-116); the court/judge trigger of a file (D-115) also guards a session's.
- **SessionReminder** 🔒 — D-036 without `channel` (every reminder is email + in-app): recipientId (attending or responsible
  lawyer, one row each), daysBefore, scheduledFor (09:00 office time), status, jobId?, sentAt?, acknowledgedAt? (D-116, D-117). **SessionPartyAttendance** 🔒 — sessionId, partyId, attended?, representedBy?, notes?.
- **Witness** 🔒 / **WitnessStatement** 🔒 — as Notion, statement.aiSummaryId?.

## Documents & OCR
- **DocumentFolder** 🔒 — fileId, parentId?, name? | systemKey? (PLEADINGS, EVIDENCE, COURT_ORDERS, CONTRACTS,
  CORRESPONDENCE, CLIENT_UPLOADS: created for every file, at the root, no stored name, fixed). D-119.
- **Document** 🔒 — fileId, folderId?, sessionId?, name, originalFilename, `documentType` (PLEADING, EVIDENCE,
  CONTRACT_DRAFT, FINAL_CONTRACT, WILL, NDA, COURT_ORDER, JUDGMENT, CLIENT_INSTRUCTION, INVOICE, LEGAL_NOTICE,
  DEMAND_LETTER, POWER_OF_ATTORNEY, CORRESPONDENCE, OTHER), mimeType, sizeBytes, checksumSha256, storageKey,
  currentVersion, `status: UPLOADED|SCANNING|PROCESSING|READY|FAILED|QUARANTINED`, `ocrStatus: NOT_NEEDED|PENDING|
  DONE|FAILED` (NOT_NEEDED = READY without text: a legacy .doc, or OCR off for the office — D-139), language
  (AR|EN|MIXED), isConfidential, sharedWithClient, uploadedById (an office user; a client upload is credited to
  the lawyer who accepted it, D-187), deletedAt.
- **ClientUpload** 🔒 — a file sent through the portal, waiting for review (D-187): fileId, clientId, clientUserId,
  the stored object (originalFilename, mimeType, sizeBytes, checksumSha256, storageKey), `status: SCANNING|
  PENDING_REVIEW|ACCEPTED|REJECTED|QUARANTINED|FAILED`, rejectionReason, reviewedById/At, documentId (once accepted).
- **PortalThread** 🔒 / **PortalMessage** 🔒 — the conversation of one portal account on one file (D-280): thread
  (fileId, clientId, clientUserId, `status: OPEN|CLOSED`, closedAt/ById, lastMessageAt, office/clientNotifiedAt);
  message (threadId, senderUserId | senderClientUserId, encrypted body ≤ 4000, readAt by the other side).
- **DocumentVersion** 🔒 — versionNumber, storageKey, originalFilename, mimeType, sizeBytes, checksum, createdById,
  changeNote; append-only, the first upload included (storage use = sum of version sizes, D-119).
- **DocumentText** 🔒 — documentId, versionNumber, text, `searchVectorSimple tsvector`, `searchVectorEnglish tsvector`,
  pageCount, ocrEngine (docx|xlsx|csv|pdf-text-layer|tesseract|google-vision), ocrConfidence, `ocrCostUsd?` (Vision, D-142), `pageConfidences jsonb?` (OCR only:
  mean word confidence per page, D-139), extractedAt. (Replaces DocumentSearchIndex; keeps big text out of Document.)

## Tasks
- **Task** 🔒 — fileId?, title, description, dueDate, `priority`, `status: TODO|IN_PROGRESS|BLOCKED|DONE`,
  assignedToId, createdById, completedAt, sortOrder (Kanban), sourceType? (TEMPLATE|AI_NEXT_STEP|MANUAL), sourceId?,
  isRecurring, recurrenceRule (RRULE string, Phase 2), reminderSentAt.

## Billing
- **TimeEntry** 🔒 — userId, fileId, date, durationHours Decimal(6,2), description, isBillable, hourlyRate, currency,
  invoiceId? (locks entry once invoiced). Built in D-152 with `TimeTimer` (one running timer per user).
- **Invoice** 🔒 — clientId, fileId? (null = consolidated), invoiceNumber (`@@unique([officeId, invoiceNumber])`,
  `INV-{YEAR}-{SEQ:4}`), issueDate, dueDate, currency, subtotal, taxRatePercent, taxAmount, total,
  `status: DRAFT|SENT|PAID|OVERDUE|VOID`, sentAt, paidAt, notes, pdfStorageKey, sharedWithClient.
- **InvoiceLineItem** 🔒 — description, quantity, unitPrice, amount, timeEntryId?.

## AI
- **FileClaim** 🔒 — fileId, kind CLAIM|DEFENSE, text (≤ 1,000), at most 30 per file · **EvidenceSuggestion** 🔒 — claimId,
  kind SUPPORT (documentId, versionNumber, excerpt, strength STRONG|PARTIAL|WEAK) | MISSING, rationale, isConfidential,
  status PROPOSED|ACCEPTED|REJECTED + decidedBy; only accepted supports are linked evidence (D-281).
- **AiSummary** 🔒 — `sourceType` (D-039), sourceId, fileId, versionNumber?, language, summary, keyFacts JSON, keyLegalIssues
  JSON, parties JSON, dates JSON, (session summaries add nextSteps JSON?, riskAssessment?; a voice note's task suggestions
  are a VOICE_NOTE summary whose nextSteps carry an assigneeHint, D-299), model, provider, promptVersion,
  chunks, aiJobId?, createdById, createdAt; append-only, unique per source + version + language + prompt version (D-148).
- **ContractAnalysis** 🔒 — documentId, fileId, versionNumber, language, jurisdiction (the file's), riskScore 0–100,
  riskLevel, clauses JSON `[{title, excerpt, risk, explanation}]`, missingClauses JSON, recommendations JSON,
  droppedClauses, model, provider, promptVersion, chunks, regeneration, aiJobId?, createdById; append-only (D-282).
- **AiJob** 🔒 — type, sourceType, sourceId, status QUEUED|RUNNING|SUCCEEDED|FAILED, errorCode, attempts, result (ids only),
  dedupeKey? (one live job per key, D-148), createdById, startedAt, finishedAt; the row id is the queue job id (D-130).
- **AiUsage** 🔒 — feature, provider, model, inputTokens, outputTokens, costUsd Decimal(10,6), durationMs, cached, succeeded, audioSeconds? (billed seconds for TRANSCRIPTION, D-298)
  (D-144), partial (D-148), redactionStats (D-131), userId.
- **LocalCourtProcess** (reference, D-037/D-273) — officeId? (null = platform row), jurisdiction, courtType, fileType?
  (code, null = any), nameAr, nameEn, isActive, steps JSON `[{id, nameAr, nameEn, description?, typicalDurationDays}]`.
- **FileProcessTracker** 🔒 — one per file (D-273): processId? (SET NULL), snapshot of the process (courtType, names, steps
  + completedOn/completedById/note), startedOn, nextDueOn (current step's expected date; overdue = before today).
- **DocumentTemplate** (reference, D-037, D-272) — officeId? (null = platform), nameAr, nameEn?, `category: TemplateCategory`,
  `language: AR|EN`, country? (Jurisdiction, null = any), body (sanitized HTML subset with `{{merge.fields}}` from the
  shared-contracts catalogue). Platform rows read-only to offices (duplicate to change).
- **GeneratedDocument** 🔒 (D-283) — fileId, templateId (no FK) + templateName/templateUpdatedAt snapshot, language,
  `format: PDF|DOCX`, `status: QUEUED|READY|FAILED`, fieldsUsed/missingFields/overriddenFields (names only), documentId?
  (the generated Document, SET NULL), errorCode?, createdById, completedAt?.
- Phase 2: EvidenceSuggestion. IngestedEmail ships with MVP-198 (D-300): `FileEmailAddress` (a file's inbound token),
  `IngestedEmail` (RECEIVED → ACCEPTED | QUARANTINED → DROPPED; plain-text body purged after 90 days) and
  `IngestedEmailAttachment` (STORED → IMPORTED as a CORRESPONDENCE document, or SKIPPED/DISCARDED).

## Cross-cutting
- **AuditLog** 🔒 — userId?|clientUserId?|platformAdminId?, entityType, entityId, `action: CREATE|UPDATE|DELETE|VIEW|
  DOWNLOAD|SHARE|LOGIN|LOGOUT|EXPORT|PERMISSION_DENIED`, oldValues JSON?, newValues JSON? (secrets redacted),
  ipAddress, userAgent, requestId, occurredAt. Append-only (no update/delete grants for app role).
- **CaseTimelineEvent** 🔒 — written only through `TimelineService.record` (D-150); portal visibility is a property of the event type (`PORTAL_TIMELINE_EVENT_TYPES`), not a column.
- **Notification** 🔒 — userId|clientUserId, type (`NOTIFICATION_TYPES`, UPPER_SNAKE, D-149), titleKey, params JSON, link, readAt, channel; kept 90 days.
- **ConsentRecord** — cookie/marketing consents.

## Invariants (test these)
1. No query on a 🔒 model without `officeId` (tenant extension throws in dev/test).
2. `fileNumber` and `invoiceNumber` unique per office and gap-free per year+type (transactional sequence).
3. Closing a file with open tasks → `BIZ-003` unless `force` with reason; closing cancels pending reminders.
4. Archived files are read-only (writes → `BIZ-007 FILE_ARCHIVED`).
5. Session conflict: same attending lawyer overlapping `[startsAt, endsAt ?? startsAt+1h)` → `409 BIZ-004`
   (can override with `acknowledgeConflict=true`).
6. Adding a party already on another office file on the opposing side → ConflictOfInterest record + warning.
7. Invoiced time entries are immutable; `PAID` invoices can't be edited (`BIZ-006`).
8. ClientUser can only reach files linked via FileClient and only `sharedWithClient` documents/invoices.
