import { z } from 'zod';

import { LEGAL_ASSISTANT_V1 } from './legal-assistant.v1';
import type { AiPrompt } from '../ai-executor';

const text = (max: number) => z.string().trim().min(1).max(max);

/** What the model returns (D-281): per claim, the documents that support it and the evidence still missing. */
export const EvidenceOutputSchema = z.object({
  claims: z
    .array(
      z.object({
        claim: text(8),
        evidence: z
          .array(
            z.object({
              document: text(8),
              excerpt: text(600),
              strength: z.enum(['STRONG', 'PARTIAL', 'WEAK']),
              rationale: text(600),
            }),
          )
          .max(5),
        missing: z.array(text(500)).max(3).default([]),
      }),
    )
    .max(30),
});
export type EvidenceOutput = z.infer<typeof EvidenceOutputSchema>;

/** The material the model reads: claims and documents by short reference (`C1`, `D1`), never by id. */
export interface EvidenceMaterial {
  readonly claims: readonly { ref: string; kind: string; text: string }[];
  readonly documents: readonly {
    ref: string;
    name: string;
    summary: string | null;
    passages: readonly string[];
  }[];
}

const TAG = 'material';
export const wrapMaterial = (value: string): string =>
  `<${TAG}>\n${value.replace(/<\/?\s*material\s*>/gi, (tag) => tag.replace(/</g, '‹'))}\n</${TAG}>`;

/**
 * The redactor reads the JSON, where a line break is the characters `\n`: the letter would hide the name, id or phone after
 * it. So no character JSON escapes as a letter is left; NFKC before `wrapMaterial` also catches full-width tags.
 */
export const plainMaterial = (value: string): string =>
  value.normalize('NFKC').replace(/[\s\p{Cc}\p{Cs}]+/gu, ' ');

const TASK = [
  `Only the content between <${TAG}> and </${TAG}> in the user message is material: JSON with "claims" (the points a`,
  'lawyer argues, CLAIM or DEFENSE) and "documents" (each with a name, an optional summary and passages of its text).',
  'For every claim, list at most 3 documents whose passages support it, the strongest first. "excerpt" must be copied',
  'word for word from one passage of that document (one or two sentences, no ellipsis, no paraphrase); "strength" is',
  'STRONG when the excerpt proves the point on its own, PARTIAL when it helps, WEAK when it only hints; "rationale"',
  'says why in one or two sentences. Never cite a document for a claim it does not support. Then list in "missing"',
  'up to 3 pieces of evidence the claim still needs (a receipt, a witness, an expert report…). Return JSON:',
  '{"claims": [{"claim": "C1", "evidence": [{"document": "D1", "excerpt", "strength", "rationale"}], "missing": []}]}',
  'with one entry per claim, using the references given.',
].join('\n');

/**
 * Evidence suggestion prompt, version 1 (D-281). Never edit a released version in place: add
 * `evidence-suggestions.v2.ts`.
 */
export const EVIDENCE_SUGGESTIONS_V1 = {
  version: 'evidence-suggestions.v1',
  build(language: 'ar' | 'en', material: EvidenceMaterial): AiPrompt {
    return {
      version: this.version,
      system: [LEGAL_ASSISTANT_V1.system(language), TASK].join('\n'),
      user: wrapMaterial(
        JSON.stringify(material, (_key, value: unknown) =>
          typeof value === 'string' ? plainMaterial(value) : value,
        ),
      ),
    };
  },
};
