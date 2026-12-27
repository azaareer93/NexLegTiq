import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Decimal } from 'decimal.js';
import { z } from 'zod';

import { cost } from './harness';
import type { Check, EvalOptions, Prices } from './harness';
import { countLeaks, leakCheck, leakError, NeverSentSchema } from './leak-check';
import { check, repairInstruction } from '../../src/modules/ai/ai-answer';
import { PiiRedactor } from '../../src/modules/ai/pii-redactor';
import { CASE_QA_V1, CaseQaOutputSchema } from '../../src/modules/ai/prompts/case-qa.v1';
import type { CaseQaOutput } from '../../src/modules/ai/prompts/case-qa.v1';
import type { AiProvider } from '../../src/modules/ai/providers/ai-provider';
import { restoreDeep } from '../../src/modules/ai/redaction';
import { verifyAnswer } from '../../src/modules/case-qa/verify-answer';

/** One synthetic file (D-195 rules: invented names, never a real file) with questions and the documents that answer them. */
export const CaseQaFixtureSchema = z.object({
  id: z.string().regex(/^(ar|en)-\d{2}-[a-z-]+$/),
  language: z.enum(['ar', 'en']),
  names: z.array(z.string().min(1)),
  /** Identifiers the redactor must hide (D-295). */
  neverSent: NeverSentSchema,
  /** Each is one retrieved passage: retrieval itself is covered by `case-qa.int.spec.ts`. */
  documents: z.array(z.object({ name: z.string().min(1), text: z.string().min(1) })).min(1),
  questions: z
    .array(
      z.object({
        question: z.string().min(1),
        /** Names of the documents to cite; empty when the file has no answer. */
        answeredBy: z.array(z.string()),
      }),
    )
    .min(1),
});
export type CaseQaFixture = z.infer<typeof CaseQaFixtureSchema>;

/** A question with its file: one model call. */
export interface CaseQaPair {
  readonly id: string;
  readonly file: CaseQaFixture;
  readonly question: string;
  readonly answeredBy: readonly string[];
}

/** Provisional thresholds (D-290) until the first approved baseline. */
export const CASE_QA_THRESHOLDS = {
  precision: 0.8,
  recall: 0.8,
  quoted: 0.9,
  notFound: 0.9,
  schemaPassRate: 0.95,
} as const;

export interface CaseQaResult {
  readonly id: string;
  readonly schemaValid: boolean;
  readonly providerError: boolean;
  /** Documents to cite, how many of them were cited, and how many documents were cited in all. */
  readonly expected: number;
  readonly found: number;
  readonly cited: number;
  /** Citations and markers the check removed (`verifyAnswer`), and those kept. */
  readonly dropped: number;
  readonly kept: number;
  readonly status: 'VERIFIED' | 'PARTIALLY_VERIFIED' | 'NOT_FOUND' | null;
  /** Names and identifiers the redactor left in the request (D-295); a question that leaks is not sent. */
  readonly leaks: number;
  readonly latencyMs: number;
  readonly costUsd: Decimal;
  readonly error?: string;
}

export interface CaseQaRun {
  readonly promptVersion: string;
  readonly provider: string;
  readonly model: string;
  readonly results: readonly CaseQaResult[];
}

export const loadCaseQaPairs = (dir: string): CaseQaPair[] =>
  readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .flatMap((name) =>
      z.array(CaseQaFixtureSchema).parse(JSON.parse(readFileSync(join(dir, name), 'utf8'))),
    )
    .flatMap((file) => file.questions.map((q, i) => ({ id: `${file.id}-q${i + 1}`, file, ...q })));

/** One question the way `CaseAnswerer` asks it: redaction, one repair, names restored, citations checked. */
async function evaluate(
  { id, file, question, answeredBy }: CaseQaPair,
  provider: AiProvider,
  prices: Prices,
  options: EvalOptions,
): Promise<CaseQaResult> {
  const passages = file.documents.map((d, i) => ({
    ref: `P${i + 1}`,
    document: { id: d.name, name: d.name, versionNumber: 1 },
    chunkIndex: 0,
    start: 0,
    text: d.text,
  }));
  const prompt = CASE_QA_V1.build(file.language, {
    question,
    passages: passages.map(({ ref, document, text }) => ({ ref, document: document.name, text })),
  });
  const redacted = new PiiRedactor().redact([prompt.system, prompt.user], { names: file.names });
  const [system = '', user = ''] = redacted.texts;
  const leaks = countLeaks([system, user], [...file.names, ...file.neverSent]);
  const request = {
    feature: 'CASE_QA',
    system,
    user,
    jsonSchema: z.toJSONSchema(CaseQaOutputSchema, { io: 'input', unrepresentable: 'any' }),
    maxOutputTokens: options.maxOutputTokens,
    temperature: options.temperature,
    signal: AbortSignal.timeout(100_000),
  };
  const started = performance.now();
  let spent = new Decimal(0);
  const result = (fields: Partial<CaseQaResult>): CaseQaResult => ({
    id,
    schemaValid: false,
    providerError: false,
    expected: answeredBy.length,
    found: 0,
    cited: 0,
    dropped: 0,
    kept: 0,
    status: null,
    leaks,
    latencyMs: Math.round(performance.now() - started),
    costUsd: spent,
    ...fields,
  });
  if (leaks > 0) return result({ error: leakError(leaks) });
  try {
    const first = await provider.complete(request);
    spent = spent.plus(cost(prices, provider.model, first));
    let answer = check(first.text, CaseQaOutputSchema);
    if (!answer.ok) {
      const repair = await provider.complete({
        ...request,
        followUp: repairInstruction(answer.problem),
      });
      spent = spent.plus(cost(prices, provider.model, repair));
      answer = check(repair.text, CaseQaOutputSchema);
    }
    if (!answer.ok) return result({ error: `schema: ${answer.problem}` });
    const restored = CaseQaOutputSchema.safeParse(restoreDeep(answer.value, redacted.restore));
    if (!restored.success) return result({ error: 'schema: after the names were restored' });
    const checked = verifyAnswer(restored.data, passages);
    const cited = new Set(checked.citations.map((c) => c.document.name));
    return result({
      schemaValid: true,
      found: answeredBy.filter((name) => cited.has(name)).length,
      cited: cited.size,
      dropped: checked.dropped,
      kept: checked.citations.length,
      status: checked.status,
    });
  } catch (error) {
    // Provider errors never quote the input (ai-provider.ts).
    return result({ providerError: true, error: error instanceof Error ? error.name : 'error' });
  }
}

export async function runCaseQaEvals(
  pairs: readonly CaseQaPair[],
  provider: AiProvider,
  prices: Prices = {},
  options: EvalOptions = { maxOutputTokens: 4096, temperature: 0.2 },
): Promise<CaseQaRun> {
  const results: CaseQaResult[] = [];
  for (const pair of pairs) results.push(await evaluate(pair, provider, prices, options));
  return {
    promptVersion: CASE_QA_V1.version,
    provider: provider.name,
    model: provider.model,
    results,
  };
}

export function caseQaChecks({ results }: CaseQaRun): Check[] {
  const sum = (of: (r: CaseQaResult) => number) => results.reduce((n, r) => n + of(r), 0);
  const answered = results.filter((r) => !r.providerError);
  const unanswerable = results.filter((r) => r.expected === 0);
  // Nothing to measure is a failure, never a pass.
  const rate = (name: string, part: number, whole: number, target: number): Check => ({
    name,
    value: `${((whole === 0 ? 0 : part / whole) * 100).toFixed(1)}%`,
    target: `≥ ${target * 100}%`,
    pass: whole > 0 && part / whole >= target,
  });
  const found = sum((r) => r.found);
  const kept = sum((r) => r.kept);
  const t = CASE_QA_THRESHOLDS;
  const errors = results.length - answered.length;
  return [
    rate(
      'Citation precision (cited documents that answer the question)',
      found,
      sum((r) => r.cited),
      t.precision,
    ),
    rate(
      'Citation recall',
      found,
      sum((r) => r.expected),
      t.recall,
    ),
    rate('Citations that passed the check', kept, kept + sum((r) => r.dropped), t.quoted),
    rate(
      'Unanswerable questions said to be so',
      unanswerable.filter((r) => r.status === 'NOT_FOUND').length,
      unanswerable.length,
      t.notFound,
    ),
    rate(
      'Schema pass rate',
      answered.filter((r) => r.schemaValid).length,
      answered.length,
      t.schemaPassRate,
    ),
    { name: 'Provider errors', value: String(errors), target: '0', pass: errors === 0 },
    leakCheck(results),
  ];
}

export function renderCaseQaReport(run: CaseQaRun, date: string): string {
  const all = caseQaChecks(run);
  const total = run.results.reduce((sum, r) => sum.plus(r.costUsd), new Decimal(0));
  return [
    `# AI evals — case questions — ${run.promptVersion} — ${date}`,
    '',
    `Provider **${run.provider}**, model **${run.model}**, ${run.results.length} questions, total cost **$${total.toFixed(4)}**.`,
    run.provider === 'fake'
      ? 'Result: **HARNESS CHECK ONLY** — the fake provider answers from the expectations; never paste this as an eval.'
      : `Result: **${all.every((c) => c.pass) ? 'PASS' : 'FAIL'}** (thresholds: D-290).`,
    '',
    '| Check | Value | Target | |',
    '| --- | --- | --- | --- |',
    ...all.map((c) => `| ${c.name} | ${c.value} | ${c.target} | ${c.pass ? 'pass' : 'FAIL'} |`),
    '',
    '| Question | Schema | Status | Found | Cited | Removed | Latency | Cost (USD) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...run.results.map(
      (r) =>
        `| ${r.id} | ${r.schemaValid ? 'ok' : `FAIL (${r.error ?? ''})`} | ${r.status ?? '—'} | ${r.found}/${r.expected} | ${r.cited} | ${r.dropped} | ${(r.latencyMs / 1000).toFixed(1)} s | ${r.costUsd.toFixed(6)} |`,
    ),
    '',
  ].join('\n');
}

/** What `--provider fake` answers: the expectations, quoting the start of each document. */
export const fakeCaseAnswer = ({ file, answeredBy }: CaseQaPair): CaseQaOutput => {
  const cited = file.documents.flatMap((d, i) =>
    answeredBy.includes(d.name) ? [{ passage: `P${i + 1}`, quote: d.text.slice(0, 20) }] : [],
  );
  return {
    found: cited.length > 0,
    answer: cited.map((c) => `x [${c.passage}]`).join(' '),
    citations: cited,
  };
};
