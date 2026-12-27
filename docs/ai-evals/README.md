# AI evaluation reports

One file per real run of the eval harness (D-195): `<date>-<promptVersion>.md`, written by

```bash
export OPENAI_API_KEY=… OPENAI_MODEL=…            # or GEMINI_API_KEY + GEMINI_MODEL with --provider gemini
export AI_MODEL_PRICES='{"<model>":{"input":0.15,"output":0.6}}'   # optional, USD per million tokens
pnpm nx run backend-api:ai-evals --feature summary --provider openai
```

Run it locally before adding a prompt version or changing a model; never in CI. It exits 1 when a threshold fails, and
a failing report blocks the change (manual gate, PR template "AI changes").

| Check | Threshold |
| --- | --- |
| ROUGE-L, mean, English | ≥ 0.6 |
| ROUGE-L, mean, Arabic | ≥ 0.5 (provisional) |
| Schema pass rate (after one repair) | ≥ 95 % |
| Documents citing an article, law or case number not in the source | < 5 % |
| Latency p95 per document | < 10 s |

The set is `apps/backend-api/test/ai-evals/fixtures/summary/` — synthetic documents only (invented names and numbers),
never a real or anonymised client file. Changing a reference summary needs the owner's approval in the PR.
**Evidence suggestions** (`--feature evidence`, D-281; fixtures in `fixtures/evidence/`, 5 files): recall and precision of the
claim–document pairs ≥ 70 %, excerpts found in their document ≥ 90 %, missing evidence named for unsupported claims ≥ 90 %,
schema ≥ 95 % — provisional until the first real run.
**Case questions** (`--feature case-qa`, D-290; fixtures in `fixtures/case-qa/`, 17 questions on 4 files): citation precision
and recall ≥ 80 %, citations passing the check ≥ 90 %, unanswerable questions said to be so ≥ 90 %, schema ≥ 95 % —
provisional until the first real run.

`--provider fake` answers with the references and only checks that the harness works.

**Redaction leak check** (every feature, D-295): before each call, the fixture's `names` and `neverSent` identifiers must
all be hidden. A fixture that leaks is not sent, and the check "Names and identifiers left in what was sent" (target 0)
fails the run.
