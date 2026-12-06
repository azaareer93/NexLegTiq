import { AI_RISK_LEVELS } from '@nexlegtiq/shared-types';
import type { AiRiskLevel, Jurisdiction } from '@nexlegtiq/shared-types';
import { z } from 'zod';

import { system, wrap } from './document-summary.v1';
import type { Language } from './document-summary.v1';
import type { AiPrompt } from '../ai-executor';

const item = (max: number) => z.string().trim().min(1).max(max);
const RISK = z.enum(AI_RISK_LEVELS);

/** The level of a score, by the bands the prompt states: the stored level always matches the score (D-274). */
export const riskLevelOf = (score: number): AiRiskLevel =>
  score >= 67 ? 'HIGH' : score >= 34 ? 'MEDIUM' : 'LOW';

const ClauseSchema = z.object({
  title: item(200),
  /** Quoted word for word from the contract; checked against the text after the answer (D-274). */
  excerpt: item(1000),
  risk: RISK,
  explanation: item(1000),
});

/** The analysis the model returns (D-274); the stored row carries the same fields plus what the job knows. */
export const ContractAnalysisOutputSchema = z.object({
  riskScore: z.number().int().min(0).max(100),
  riskLevel: RISK,
  clauses: z.array(ClauseSchema).max(20),
  missingClauses: z.array(item(300)).max(15),
  recommendations: z.array(item(500)).max(15),
});
export type ContractAnalysisOutput = z.infer<typeof ContractAnalysisOutputSchema>;

/** One part of a long contract (the map step): its risky clauses and the topics it covers, merged later. */
export const ContractPartNotesSchema = z.object({
  clauses: z.array(ClauseSchema).max(20),
  coveredTopics: z.array(item(200)).max(30),
});
export type ContractPartNotes = z.infer<typeof ContractPartNotesSchema>;

const COUNTRY: Record<Exclude<Jurisdiction, 'OTHER'>, string> = {
  PALESTINE: 'Palestine',
  JORDAN: 'Jordan',
  EGYPT: 'Egypt',
  SAUDI_ARABIA: 'Saudi Arabia',
  UAE: 'the United Arab Emirates',
  KUWAIT: 'Kuwait',
  QATAR: 'Qatar',
  OMAN: 'Oman',
  BAHRAIN: 'Bahrain',
  LEBANON: 'Lebanon',
  IRAQ: 'Iraq',
  MOROCCO: 'Morocco',
  USA: 'the United States',
  UK: 'the United Kingdom',
};

const CLAUSE = [
  '{"title": a short name of the clause, "excerpt": the clause text copied word for word from the contract (a short',
  'passage, no paraphrase, no ellipsis), "risk": "LOW" | "MEDIUM" | "HIGH", "explanation": why it is a risk for our',
  'client under that law}',
].join(' ');

const SHAPE = [
  'Return JSON with these keys:',
  '"riskScore": 0 (no risk) to 100 (do not sign);',
  '"riskLevel": "LOW" (score below 34), "MEDIUM" (34 to 66) or "HIGH" (67 and above);',
  `"clauses": up to 20 risky or unusual clauses, each ${CLAUSE};`,
  '"missingClauses": up to 15 clauses a contract of this kind should have under that law and this one lacks;',
  '"recommendations": up to 15 concrete changes a lawyer should negotiate or make.',
].join('\n');

const PART_SHAPE = [
  'Return JSON with these keys:',
  `"clauses": up to 20 risky or unusual clauses of this part, each ${CLAUSE};`,
  '"coveredTopics": the topics this part covers (e.g. payment, termination, governing law, dispute resolution).',
].join('\n');

export const lawOf = (jurisdiction: Jurisdiction): string =>
  jurisdiction === 'OTHER'
    ? 'The governing country is not known: assess it under general contract practice and say where local law matters.'
    : `Assess it under the law and the usual contract practice of ${COUNTRY[jurisdiction]}.`;

/**
 * Contract analysis prompts, version 1 (D-274). A contract that fits one call is analysed directly; a long one is read
 * in parts (`part`), whose notes are then merged (`merge`). The jurisdiction (the file's country) is stated in every
 * prompt. Never edit a released version in place: add `contract-analysis.v2.ts`.
 */
export const CONTRACT_ANALYSIS_V1 = {
  version: 'contract-analysis.v1',
  whole(language: Language, jurisdiction: Jurisdiction, text: string): AiPrompt {
    return {
      version: this.version,
      system: system(language, `Review the contract. ${lawOf(jurisdiction)}`, SHAPE),
      user: wrap(text),
    };
  },
  part(
    language: Language,
    jurisdiction: Jurisdiction,
    text: string,
    index: number,
    count: number,
  ): AiPrompt {
    return {
      version: this.version,
      system: system(
        language,
        `The material is part ${index + 1} of ${count} of one contract. Review this part only; the notes are merged later. ${lawOf(jurisdiction)}`,
        PART_SHAPE,
      ),
      user: wrap(text),
    };
  },
  merge(
    language: Language,
    jurisdiction: Jurisdiction,
    notes: readonly ContractPartNotes[],
  ): AiPrompt {
    return {
      version: this.version,
      system: system(
        language,
        [
          `The material is review notes on the ${notes.length} parts of one contract, in order. Merge them into one`,
          'review of the whole contract: keep the riskiest clauses with their excerpts unchanged, and judge missing',
          `clauses from the topics all parts cover. ${lawOf(jurisdiction)}`,
        ].join(' '),
        SHAPE,
      ),
      user: wrap(JSON.stringify(notes)),
    };
  },
};
