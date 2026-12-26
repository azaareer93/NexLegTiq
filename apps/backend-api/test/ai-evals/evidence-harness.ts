import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CLAIM_KINDS } from '@nexlegtiq/shared-types';
import { Decimal } from 'decimal.js';
import { z } from 'zod';

import { cost } from './harness';
import type { Check, EvalOptions, Prices } from './harness';
import { countLeaks, leakCheck, leakError, NeverSentSchema } from './leak-check';
import { check, repairInstruction } from '../../src/modules/ai/ai-answer';
import { PiiRedactor } from '../../src/modules/ai/pii-redactor';
import {
  EVIDENCE_SUGGESTIONS_V1,
  EvidenceOutputSchema,
} from '../../src/modules/ai/prompts/evidence-suggestions.v1';
import type { EvidenceOutput } from '../../src/modules/ai/prompts/evidence-suggestions.v1';
import type { AiProvider } from '../../src/modules/ai/providers/ai-provider';
import { restoreDeep } from '../../src/modules/ai/redaction';
import { toSuggestions } from '../../src/modules/evidence/evidence-output';

/** One synthetic file (D-195 rules: invented names, never a real file) and the documents a lawyer would cite. */
export const EvidenceFixtureSchema = z.object({
  id: z.string().regex(/^(ar|en)-\d{2}-[a-z-]+$/),
  language: z.enum(['ar', 'en']),
  names: z.array(z.string().min(1)).default([]),
  /** Identifiers the redactor must hide (D-295). */
  neverSent: NeverSentSchema,
  documents: z.array(z.object({ name: z.string().min(1), text: z.string().min(1) })).min(1),
  claims: z
    .array(
      z.object({
        kind: z.enum(CLAIM_KINDS),
        text: z.string().min(1),
        /** Names of the documents that support it; empty when the file has no evidence for it. */
        supportedBy: z.array(z.string()),
      }),
    )
    .min(1)
    // One call's worth (CLAIMS_PER_CALL).
    .max(5),
});
export type EvidenceFixture = z.infer<typeof EvidenceFixtureSchema>;

/** Provisional thresholds (D-281) until the first approved baseline. */
export const EVIDENCE_THRESHOLDS = {
  recall: 0.7,
  precision: 0.7,
  quoted: 0.9,
  missing: 0.9,
  schemaPassRate: 0.95,
} as const;

export interface EvidenceResult {
  readonly id: string;
  readonly schemaValid: boolean;
  readonly providerError: boolean;
  /** Expected claim–document pairs, how many were proposed, and how many pairs were proposed in all. */
  readonly expected: number;
  readonly found: number;
  readonly proposed: number;
  /** Supports dropped: the excerpt is not in the document, or the reference is unknown. */
  readonly dropped: number;
  /** Claims without evidence in the file, and how many of them got a missing-evidence item. */
  readonly unsupported: number;
  readonly unsupportedNamed: number;
  /** Names and identifiers the redactor left in the request (D-295); a file that leaks is not sent. */
  readonly leaks: number;
  readonly latencyMs: number;
  readonly costUsd: Decimal;
  readonly error?: string;
}

export interface EvidenceRun {
  readonly promptVersion: string;
  readonly provider: string;
  readonly model: string;
  readonly results: readonly EvidenceResult[];
}

export const loadEvidenceFixtures = (dir: string): EvidenceFixture[] =>
  readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .flatMap((file) =>
      z.array(EvidenceFixtureSchema).parse(JSON.parse(readFileSync(join(dir, file), 'utf8'))),
    );

/** One file the way `EvidenceSuggester` reads up to five claims: redaction, one repair, names restored, quotes checked. */
async function evaluate(
  fixture: EvidenceFixture,
  provider: AiProvider,
  prices: Prices,
  options: EvalOptions,
): Promise<EvidenceResult> {
  const claims = fixture.claims.map((c, i) => ({ ...c, ref: `C${i + 1}`, id: `C${i + 1}` }));
  const documents = fixture.documents.map((d, i) => ({
    ...d,
    ref: `D${i + 1}`,
    id: d.name,
    versionNumber: 1,
  }));
  const prompt = EVIDENCE_SUGGESTIONS_V1.build(fixture.language, {
    claims: claims.map(({ ref, kind, text }) => ({ ref, kind, text })),
    documents: documents.map(({ ref, name, text }) => ({
      ref,
      name,
      summary: null,
      passages: [text],
    })),
  });
  const redacted = new PiiRedactor().redact([prompt.system, prompt.user], {
    names: fixture.names,
  });
  const [system = '', user = ''] = redacted.texts;
  const leaks = countLeaks([system, user], [...fixture.names, ...fixture.neverSent]);
  const request = {
    feature: 'EVIDENCE',
    system,
    user,
    jsonSchema: z.toJSONSchema(EvidenceOutputSchema, { io: 'input', unrepresentable: 'any' }),
    maxOutputTokens: options.maxOutputTokens,
    temperature: options.temperature,
    signal: AbortSignal.timeout(100_000),
  };
  const expected = new Set(claims.flatMap((c) => c.supportedBy.map((name) => `${c.id}:${name}`)));
  const unsupported = claims.filter((c) => c.supportedBy.length === 0);
  const started = performance.now();
  let spent = new Decimal(0);
  const result = (fields: Partial<EvidenceResult>): EvidenceResult => ({
    id: fixture.id,
    schemaValid: false,
    providerError: false,
    expected: expected.size,
    found: 0,
    proposed: 0,
    dropped: 0,
    unsupported: unsupported.length,
    unsupportedNamed: 0,
    leaks,
    latencyMs: Math.round(performance.now() - started),
    costUsd: spent,
    ...fields,
  });
  if (leaks > 0) return result({ error: leakError(leaks) });
  try {
    const first = await provider.complete(request);
    spent = spent.plus(cost(prices, provider.model, first));
    let answer = check(first.text, EvidenceOutputSchema);
    if (!answer.ok) {
      const followUp = repairInstruction(answer.problem);
      const repair = await provider.complete({ ...request, followUp });
      spent = spent.plus(cost(prices, provider.model, repair));
      answer = check(repair.text, EvidenceOutputSchema);
    }
    if (!answer.ok) return result({ error: `schema: ${answer.problem}` });
    const restored = EvidenceOutputSchema.safeParse(restoreDeep(answer.value, redacted.restore));
    if (!restored.success) return result({ error: 'schema: after the names were restored' });
    const { suggestions, dropped } = toSuggestions(restored.data, claims, documents);
    const pairs = suggestions.flatMap((s) =>
      s.kind === 'SUPPORT' ? [`${s.claimId}:${s.documentId}`] : [],
    );
    const named = new Set(suggestions.filter((s) => s.kind === 'MISSING').map((s) => s.claimId));
    return result({
      schemaValid: true,
      found: pairs.filter((pair) => expected.has(pair)).length,
      proposed: pairs.length,
      dropped,
      unsupportedNamed: unsupported.filter((c) => named.has(c.id)).length,
    });
  } catch (error) {
    // Provider errors never quote the input (ai-provider.ts).
    return result({ providerError: true, error: error instanceof Error ? error.name : 'error' });
  }
}

export async function runEvidenceEvals(
  fixtures: readonly EvidenceFixture[],
  provider: AiProvider,
  prices: Prices = {},
  options: EvalOptions = { maxOutputTokens: 4096, temperature: 0.2 },
): Promise<EvidenceRun> {
  const results: EvidenceResult[] = [];
  for (const fixture of fixtures) results.push(await evaluate(fixture, provider, prices, options));
  return {
    promptVersion: EVIDENCE_SUGGESTIONS_V1.version,
    provider: provider.name,
    model: provider.model,
    results,
  };
}

export function evidenceChecks({ results }: EvidenceRun): Check[] {
  const sum = (of: (r: EvidenceResult) => number) => results.reduce((n, r) => n + of(r), 0);
  const answered = results.filter((r) => !r.providerError);
  // Nothing to measure is a failure, never a pass.
  const rate = (name: string, part: number, whole: number, target: number): Check => ({
    name,
    value: `${((whole === 0 ? 0 : part / whole) * 100).toFixed(1)}%`,
    target: `≥ ${target * 100}%`,
    pass: whole > 0 && part / whole >= target,
  });
  const found = sum((r) => r.found);
  const proposed = sum((r) => r.proposed);
  const t = EVIDENCE_THRESHOLDS;
  const errors = results.length - answered.length;
  return [
    rate(
      'Recall of expected claim–document pairs',
      found,
      sum((r) => r.expected),
      t.recall,
    ),
    rate('Precision of proposed pairs', found, proposed, t.precision),
    rate('Excerpts found in their document', proposed, proposed + sum((r) => r.dropped), t.quoted),
    rate(
      'Unsupported claims with missing evidence named',
      sum((r) => r.unsupportedNamed),
      sum((r) => r.unsupported),
      t.missing,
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

export function renderEvidenceReport(run: EvidenceRun, date: string): string {
  const all = evidenceChecks(run);
  const total = run.results.reduce((sum, r) => sum.plus(r.costUsd), new Decimal(0));
  return [
    `# AI evals — evidence — ${run.promptVersion} — ${date}`,
    '',
    `Provider **${run.provider}**, model **${run.model}**, ${run.results.length} files, total cost **$${total.toFixed(4)}**.`,
    run.provider === 'fake'
      ? 'Result: **HARNESS CHECK ONLY** — the fake provider answers from the expectations; never paste this as an eval.'
      : `Result: **${all.every((c) => c.pass) ? 'PASS' : 'FAIL'}** (thresholds: D-281).`,
    '',
    '| Check | Value | Target | |',
    '| --- | --- | --- | --- |',
    ...all.map((c) => `| ${c.name} | ${c.value} | ${c.target} | ${c.pass ? 'pass' : 'FAIL'} |`),
    '',
    '| File | Schema | Found | Proposed | Dropped | Latency | Cost (USD) |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...run.results.map(
      (r) =>
        `| ${r.id} | ${r.schemaValid ? 'ok' : `FAIL (${r.error ?? ''})`} | ${r.found}/${r.expected} | ${r.proposed} | ${r.dropped} | ${(r.latencyMs / 1000).toFixed(1)} s | ${r.costUsd.toFixed(6)} |`,
    ),
    '',
  ].join('\n');
}

/** What `--provider fake` answers: the expectations, quoting the start of each document without its names. */
export const fakeEvidence = (fixture: EvidenceFixture): EvidenceOutput => ({
  claims: fixture.claims.map((claim, i) => ({
    claim: `C${i + 1}`,
    evidence: claim.supportedBy.map((name) => {
      const at = fixture.documents.findIndex((d) => d.name === name);
      return {
        document: `D${at + 1}`,
        excerpt: fixture.documents[at]?.text.slice(0, 40) ?? '',
        strength: 'STRONG' as const,
        rationale: name,
      };
    }),
    missing: claim.supportedBy.length === 0 ? ['x'] : [],
  })),
});
