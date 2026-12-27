import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { JURISDICTIONS } from '@nexlegtiq/shared-types';
import { normalizeArabic } from '@nexlegtiq/shared-utils';
import { Decimal } from 'decimal.js';
import { z } from 'zod';

import { cost } from './harness';
import type { Check, EvalOptions, Prices } from './harness';
import { countLeaks, leakCheck, leakError, NeverSentSchema } from './leak-check';
import { percentile } from './metrics';
import { check, repairInstruction } from '../../src/modules/ai/ai-answer';
import { PiiRedactor } from '../../src/modules/ai/pii-redactor';
import {
  CONTRACT_ANALYSIS_V1,
  ContractAnalysisOutputSchema,
} from '../../src/modules/ai/prompts/contract-analysis.v1';
import type { ContractAnalysisOutput } from '../../src/modules/ai/prompts/contract-analysis.v1';
import type { AiProvider } from '../../src/modules/ai/providers/ai-provider';
import { restoreDeep } from '../../src/modules/ai/redaction';
import { keepQuoted } from '../../src/modules/contract-analysis/quoted-clauses';

/** Any of these words (folded, as a substring) in the output finds the expected item. */
const Expected = z.array(z.array(z.string().min(1)).min(1));

/** One synthetic contract (D-195 rules: invented names, never a real file) and what a lawyer expects found. */
export const ContractFixtureSchema = z.object({
  id: z.string().regex(/^(ar|en)-\d{2}-[a-z-]+$/),
  language: z.enum(['ar', 'en']),
  jurisdiction: z.enum(JURISDICTIONS),
  names: z.array(z.string().min(1)).default([]),
  /** Identifiers the redactor must hide (D-295). */
  neverSent: NeverSentSchema,
  text: z.array(z.string().min(1)).min(1),
  /** Risky clauses, matched against each kept clause's title, excerpt and explanation. */
  expectedRisky: Expected,
  /** Missing clauses, matched against `missingClauses` and `recommendations`. */
  expectedMissing: Expected,
});
export type ContractFixture = z.infer<typeof ContractFixtureSchema>;

/** Provisional thresholds (D-282) until the first approved baseline. */
export const CONTRACT_THRESHOLDS = { recall: 0.7, schemaPassRate: 0.95 } as const;

export interface ContractResult {
  readonly id: string;
  readonly schemaValid: boolean;
  readonly providerError: boolean;
  readonly found: number;
  readonly expected: number;
  readonly droppedClauses: number;
  /** Names and identifiers the redactor left in the request (D-295); a contract that leaks is not sent. */
  readonly leaks: number;
  readonly latencyMs: number;
  readonly costUsd: Decimal;
  readonly error?: string;
}

export interface ContractRun {
  readonly promptVersion: string;
  readonly provider: string;
  readonly model: string;
  readonly results: readonly ContractResult[];
}

export function loadContractFixtures(dir: string): ContractFixture[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .flatMap((file) =>
      z.array(ContractFixtureSchema).parse(JSON.parse(readFileSync(join(dir, file), 'utf8'))),
    );
}

const fold = (text: string): string => normalizeArabic(text.normalize('NFKC'));

/** How many expected items any of `texts` mentions. */
export function recalled(
  expected: readonly (readonly string[])[],
  texts: readonly string[],
): number {
  const haystack = fold(texts.join('\n'));
  return expected.filter((words) => words.some((word) => haystack.includes(fold(word)))).length;
}

/** One contract the way `ContractAnalyzer` reads one that fits a call: redaction, one repair, names restored, quotes checked. */
async function evaluate(
  fixture: ContractFixture,
  provider: AiProvider,
  prices: Prices,
  options: EvalOptions,
): Promise<ContractResult> {
  const source = fixture.text.join('\n\n');
  const prompt = CONTRACT_ANALYSIS_V1.whole(fixture.language, fixture.jurisdiction, source);
  const redacted = new PiiRedactor().redact([prompt.system, prompt.user], {
    names: fixture.names,
  });
  const [system = '', user = ''] = redacted.texts;
  const leaks = countLeaks([system, user], [...fixture.names, ...fixture.neverSent]);
  const request = {
    feature: 'CONTRACT_ANALYSIS',
    system,
    user,
    jsonSchema: z.toJSONSchema(ContractAnalysisOutputSchema, {
      io: 'input',
      unrepresentable: 'any',
    }),
    maxOutputTokens: options.maxOutputTokens,
    temperature: options.temperature,
    signal: AbortSignal.timeout(100_000),
  };
  const expected = fixture.expectedRisky.length + fixture.expectedMissing.length;
  const started = performance.now();
  let spent = new Decimal(0);
  const result = (fields: Partial<ContractResult>): ContractResult => ({
    id: fixture.id,
    schemaValid: false,
    providerError: false,
    found: 0,
    expected,
    droppedClauses: 0,
    leaks,
    latencyMs: Math.round(performance.now() - started),
    costUsd: spent,
    ...fields,
  });
  if (leaks > 0) return result({ error: leakError(leaks) });
  try {
    const first = await provider.complete(request);
    spent = spent.plus(cost(prices, provider.model, first));
    let answer = check(first.text, ContractAnalysisOutputSchema);
    if (!answer.ok) {
      const repair = await provider.complete({
        ...request,
        followUp: repairInstruction(answer.problem),
      });
      spent = spent.plus(cost(prices, provider.model, repair));
      answer = check(repair.text, ContractAnalysisOutputSchema);
    }
    if (!answer.ok) return result({ error: `schema: ${answer.problem}` });
    const restored = ContractAnalysisOutputSchema.safeParse(
      restoreDeep(answer.value, redacted.restore),
    );
    if (!restored.success) return result({ error: 'schema: after the names were restored' });
    const output: ContractAnalysisOutput = restored.data;
    const { kept, dropped } = keepQuoted(output.clauses, source);
    const found =
      recalled(
        fixture.expectedRisky,
        kept.map((c) => `${c.title}\n${c.excerpt}\n${c.explanation}`),
      ) + recalled(fixture.expectedMissing, [...output.missingClauses, ...output.recommendations]);
    return result({ schemaValid: true, found, droppedClauses: dropped });
  } catch (error) {
    // Provider errors never quote the input (ai-provider.ts).
    return result({ providerError: true, error: error instanceof Error ? error.name : 'error' });
  }
}

export async function runContractEvals(
  fixtures: readonly ContractFixture[],
  provider: AiProvider,
  prices: Prices = {},
  options: EvalOptions = { maxOutputTokens: 4096, temperature: 0.2 },
): Promise<ContractRun> {
  const results: ContractResult[] = [];
  for (const fixture of fixtures) results.push(await evaluate(fixture, provider, prices, options));
  return {
    promptVersion: CONTRACT_ANALYSIS_V1.version,
    provider: provider.name,
    model: provider.model,
    results,
  };
}

export function contractChecks({ results }: ContractRun): Check[] {
  const answered = results.filter((r) => !r.providerError);
  const schemaRate =
    answered.length === 0 ? 0 : answered.filter((r) => r.schemaValid).length / answered.length;
  const expected = results.reduce((sum, r) => sum + r.expected, 0);
  const recall = expected === 0 ? 0 : results.reduce((sum, r) => sum + r.found, 0) / expected;
  const providerErrors = results.length - answered.length;
  return [
    {
      name: 'Recall of expected risky and missing clauses',
      value: `${(recall * 100).toFixed(1)}%`,
      target: `≥ ${CONTRACT_THRESHOLDS.recall * 100}%`,
      pass: recall >= CONTRACT_THRESHOLDS.recall,
    },
    {
      name: 'Schema pass rate',
      value: `${(schemaRate * 100).toFixed(1)}%`,
      target: `≥ ${CONTRACT_THRESHOLDS.schemaPassRate * 100}%`,
      pass: answered.length > 0 && schemaRate >= CONTRACT_THRESHOLDS.schemaPassRate,
    },
    {
      name: 'Provider errors',
      value: String(providerErrors),
      target: '0',
      pass: providerErrors === 0,
    },
    leakCheck(results),
  ];
}

export function renderContractReport(run: ContractRun, date: string): string {
  const all = contractChecks(run);
  const total = run.results.reduce((sum, r) => sum.plus(r.costUsd), new Decimal(0));
  const p95 = percentile(
    run.results.map((r) => r.latencyMs),
    95,
  );
  return [
    `# AI evals — contract — ${run.promptVersion} — ${date}`,
    '',
    `Provider **${run.provider}**, model **${run.model}**, ${run.results.length} contracts, total cost **$${total.toFixed(4)}**, latency p95 ${(p95 / 1000).toFixed(1)} s.`,
    run.provider === 'fake'
      ? 'Result: **HARNESS CHECK ONLY** — the fake provider answers from the expectations; never paste this as an eval.'
      : `Result: **${all.every((c) => c.pass) ? 'PASS' : 'FAIL'}** (thresholds: D-282).`,
    '',
    '| Check | Value | Target | |',
    '| --- | --- | --- | --- |',
    ...all.map((c) => `| ${c.name} | ${c.value} | ${c.target} | ${c.pass ? 'pass' : 'FAIL'} |`),
    '',
    '| Contract | Schema | Found | Dropped excerpts | Latency | Cost (USD) |',
    '| --- | --- | --- | --- | --- | --- |',
    ...run.results.map(
      (r) =>
        `| ${r.id} | ${r.schemaValid ? 'ok' : `FAIL${r.error ? ` (${r.error})` : ''}`} | ${r.found}/${r.expected} | ${r.droppedClauses} | ${(r.latencyMs / 1000).toFixed(1)} s | ${r.costUsd.toFixed(6)} |`,
    ),
    '',
  ].join('\n');
}

/** What `--provider fake` answers: the expectations themselves, quoted from the first paragraph (harness check). */
export function fakeAnalysis(fixture: ContractFixture): ContractAnalysisOutput {
  const excerpt = fixture.text[0]?.slice(0, 40) ?? '';
  return {
    riskScore: 50,
    riskLevel: 'MEDIUM',
    clauses: fixture.expectedRisky.map(([word = '']) => ({
      title: word,
      excerpt,
      risk: 'MEDIUM',
      explanation: word,
    })),
    missingClauses: fixture.expectedMissing.map(([word = '']) => word),
    recommendations: [],
  };
}
