# AI & OCR

> Source: "AI Features Implementation Guide", Backend Deep Dive, Flow Charts 1–3, Performance. Resolutions: D-014, D-057.

## OCR pipeline (MVP)
Upload (`POST /documents`, streamed to object storage, ≤ 50 MB, allow-listed MIME sniffed from bytes not extension)
→ `Document(status=SCANNING)` → ClamAV scan (fail closed → QUARANTINED + `STO-004`) → enqueue `ocr:process-document`
→ 202. Worker (`runInTenant`):
1. DOCX/XLSX/CSV → text extraction (mammoth / sheetjs), `ocrStatus=NOT_NEEDED`.
2. PDF with text layer (≥ 50 chars/page avg) → `pdfjs` text; else rasterize pages.
3. Images/scans → **Tesseract (`ara+eng`)**, keep per-page confidence. If mean confidence < 70 or Arabic handwriting suspected and
   office plan allows and the office opted in (D-142) → **Google Cloud Vision** `DOCUMENT_TEXT_DETECTION` fallback. (Textract: Phase 2 for tables/forms.)
4. Normalize Arabic (tashkeel/tatweel strip, alef/ya normalization) for the search vector only; store original text.
5. Save `DocumentText` (+ tsvectors), `Document.status=READY`, timeline `DOCUMENT_UPLOADED`, WS `document.processed`.
6. Auto-summary: if office `enableAI` and doc type ∈ {PLEADING, EVIDENCE, JUDGMENT, COURT_ORDER} and > 500 words and quota left →
   enqueue `ai:summarize-document`.
Budgets: < 30 s for ≤ 10 pages; timeouts → FAILED with retry button.

Implementation (D-132): `DocumentExtraction` (DOCX/XLSX/CSV, PDF text layer → `DocumentText`, READY, `document.processed`), other
inputs wait for OCR (PROCESSING, `ocrStatus` PENDING); failures FAILED with EXT-002, `POST documents/:id/ocr/retry`.
OCR (D-139, `extraction/ocr.ts`): scanned PDFs (rasterized by `pdftoppm` at 300 dpi, 10 pages a batch, up to `OCR_MAX_PAGES`)
and JPEG/PNG/TIFF (header-checked: ≤ 50 MP a page) through the system Tesseract `ara+eng --psm 1` (orientation detected), per-page and mean word confidence
(`DocumentText.pageConfidences`, `ocrConfidence`), engine `tesseract`; same READY path. Legacy .doc and offices with
`enableOcr` off → READY without text (`ocrStatus` NOT_NEEDED). Tesseract ships in the `worker` image only.
Google Vision fallback (D-142, `extraction/vision.ts`): weak Tesseract results re-read by Vision (EU endpoint) when the plan
flag, the office opt-in `enableVisionOcr` and the monthly page budget `ocrPagesMonthly` allow; cost stored per version.

## AI module (MVP features)
| Feature | Trigger | Output schema |
|---|---|---|
| Document summary (P0) | manual button or auto (above) | `DocumentSummarySchema { summary (50–1500 chars), keyFacts[≤10], keyLegalIssues[≤5], parties[]?, dates[{date, event}]? }` — read whole up to 60,000 characters, else in up to 8 parts (map) then merged (reduce); one counted operation (D-148) |
| Session summary + next steps (P0) | `POST sessions/:id/outcome` with minutes > 100 words, or manual | `SessionSummarySchema { summary, keyFacts[], nextSteps[{action, dueInDays?}], riskAssessment: LOW|MEDIUM|HIGH }` |
| Witness statement summary (P1-in-MVP) | manual | same as document summary |
| Evidence suggestions (Phase 2) | manual, `POST cases/:id/evidence-suggestions` | `EvidenceOutputSchema { claims[{claim, evidence[{document, excerpt, strength, rationale}], missing[]}] }` — five claims per call, excerpts checked against the text; one counted operation (D-281) |
| Case questions (Phase 2) | manual, `POST cases/:id/questions` | `CaseQaOutputSchema { found, answer, citations[{passage, quote}] }` — the 8 nearest chunks of the file's visible documents, citations checked against them, answer kept 24 h; one counted operation (D-290) |
"Create tasks from next steps" creates Task rows with `sourceType=AI_NEXT_STEP` after the user confirms (never silently).
Voice note task suggestions (D-299): the same flow on a `VOICE_NOTE` summary of a done transcript (`voice-note-tasks.v1`:
`{summary, nextSteps[{action, dueInDays from the recording day, assigneeHint}]}`), shared quota, never a confidential note;
the user picks, edits, dates and assigns before `create-tasks`; the hint only preselects a colleague in the UI.

Implementation (D-130, `apps/backend-api/src/modules/ai`): `AiExecutor.execute` / `BaseAiService`, `AiProviders` (OpenAI and
Gemini over `fetch`, fake provider for tests), `AiJobs` + `AiJobRegistry` + `AiProcessor` for the `ai` queue, `GET /jobs/:id`,
`AiJob` and `AiUsage` tables. `PiiRedactor` (D-131) is the `AI_REDACTOR`: names, emails, phones, ids and bank numbers become placeholders before any call.

Architecture (`modules/ai`):
- `AiProvider` interface → `OpenAiProvider` (primary), `GeminiProvider` (fallback), `AnthropicProvider` (optional, config switch).
  Provider chosen by `AI_PRIMARY_PROVIDER` / `AI_FALLBACK_PROVIDER`; fallback on 5xx/timeouts/rate limit, not on validation errors.
- `BaseAiService.execute({feature, cacheKey, prompt, schema, ttl})`: quota check → cache → **PII redact** → provider call
  (JSON mode, temperature 0.2, max tokens from config) → parse → Zod validate (1 repair retry) → **re-hydrate PII** →
  store AiSummary + AiUsage → cache → WS notify.
- **Legal research (D-256, `modules/ai-research`)**: `POST /ai/research` sends a general question (never case data) to
  `PerplexityProvider` (Agent API, explicit `PERPLEXITY_MODEL` + `web_search`, `store: false`), its own chain with no
  fallback, behind the platform switch `AI_RESEARCH_PROVIDER` (default `none` → AI-001). Official legal domains of the
  jurisdiction first, one open-web retry when nothing is found (paid, counted once). Citations come from the search
  annotations, never the model; the answer is kept in the AI cache (24 h per job, cache TTL per question), not in a table.
- `PromptBuilder` with versioned prompts in `modules/ai/prompts/*.v1.ts` (`promptVersion` stored with every output).
  System prompt: legal assistant for MENA law offices; accurate, structured, neutral; **not legal advice**; answer in requested
  language (MSA for Arabic); never invent citations; say "not stated in the document" when unsure.
- Input handling: chunk long documents (map-reduce summarize) instead of blind truncation; cap input tokens per plan.
- `PiiRedactor` (D-057): replaces names of the file's clients/parties/witnesses, emails, phones, national IDs, IBANs with
  stable placeholders (`[PARTY_1]`), mapping kept in memory for the job only.
- `CostTracker`: AiUsage rows (also failed and cached answers, with `succeeded`/`cached`); daily platform alert at 06:00
  UTC when yesterday's cost > `AI_COST_ALERT_THRESHOLD_USD` (email to `AI_COST_ALERT_EMAIL`; off when unset, D-144); office
  quota from plan (`aiQuotaMonthly`) = successful, non-cached operations in the office's calendar month (its time zone),
  `AUTH-103` with `{remaining: 0, quota, resetsAt}` when used up; `GET /ai/usage` → `{used, quota, remaining, resetsAt}`.
  Phase 2 features (D-297): contract analysis, evidence, case questions and transcription each need their plan flag
  (`contractAnalysis`, `evidence`, `caseQa`, `transcription`; off unless set, AUTH-102); contract analyses
  (`contractAnalysesMonthly`) and case questions (`caseQuestionsMonthly`) count against their own monthly quota and not
  `aiQuotaMonthly` (refusal detail adds `feature`); evidence counts against `aiQuotaMonthly`; transcription minutes
  (`transcriptionMinutesMonthly`) are the billed audio seconds of successful transcriptions, rounded up to whole minutes
  (D-298); embeddings are never counted.
- Cache keys: summaries are stored (`AiSummary`, one per version + language + prompt version) and served from the table, not Redis; a new version or prompt version needs a new summary (D-148). Each map step's notes are cached in Redis so a retried job does not pay for them again.
- Config (Zod env): `AI_PRIMARY_PROVIDER`, `AI_FALLBACK_PROVIDER`, `OPENAI_API_KEY`, `OPENAI_MODEL`, `GEMINI_API_KEY`, `GEMINI_MODEL`,
  `ANTHROPIC_API_KEY?`, `AI_MAX_OUTPUT_TOKENS=4096`, `AI_TEMPERATURE=0.2`, `AI_CACHE_TTL=86400`, `AI_COST_ALERT_THRESHOLD_USD` + `AI_COST_ALERT_EMAIL` (both or neither, no default; D-144).
  Model names are config, never hard-coded.

## Quality, ethics, UX
- Every AI output rendered with a disclaimer component (`<AiDisclaimer kind="summary" />`) — texts in i18n, from Notion `AI_DISCLAIMERS`.
- Show provider/model/generated-at, allow regenerate, allow "report issue" (stores feedback).
- Human-in-the-loop: AI never changes case data by itself.
- Evaluation set: 20 synthetic Arabic + English documents in `apps/backend-api/test/ai-evals/` with reference summaries;
  `nx run backend-api:ai-evals --feature summary` reports ROUGE-L, schema pass rate, hallucinated citations, latency and
  cost into `docs/ai-evals/`; run (locally, real provider) before changing prompts/models — thresholds in D-195.
- Offices can disable AI (`enableAI=false`) → endpoints return `AI-005`, UI hides AI entry points.

## Phase 2+ (not MVP)
Embeddings foundation (D-271): document chunks and a file profile vector (pgvector, HNSW cosine), kept current by the
`embed` job on the `ai` queue; `AI_EMBEDDING_PROVIDER` switches it on, `backfill-embeddings` embeds existing data.
Contract analysis vs the file's jurisdiction (D-282): `analyze-contract` job, `contract_analyses` (append-only), quotes checked
against the text; the UI is a tab of the document drawer whose recommendations become tasks after a confirm (D-285).
Similar cases (D-289): `GET cases/:id/similar`, exact cosine over the profile vectors of the office's files the caller may
see, no provider call; a card on the file's AI tab.
Case questions with cited sources (D-290).
Voice note transcription (D-298): `SpeechProviders` → Google Cloud Speech-to-Text v2 (`chirp_3`, EU multi-region), the
note decoded and cut into 55-second FLAC chunks by ffmpeg in the worker and sent inline (nothing kept at Google);
`transcribe-voice-note` on the `ai` queue; the transcript on the note (editable, searchable); minutes from billed seconds;
office opt-in `enableTranscription`; confidential notes never sent.
Later: drafting from templates, email ingestion, hallucination/bias detectors.
