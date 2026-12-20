/** A claim or a defence listed on a file (D-281). Mirrors the Prisma enum. */
export const CLAIM_KINDS = ['CLAIM', 'DEFENSE'] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];

/** A document supporting a claim, or evidence the file lacks for it (D-281). Mirrors the Prisma enum. */
export const EVIDENCE_SUGGESTION_KINDS = ['SUPPORT', 'MISSING'] as const;
export type EvidenceSuggestionKind = (typeof EVIDENCE_SUGGESTION_KINDS)[number];

/** How well an excerpt supports its claim (D-281). Mirrors the Prisma enum. */
export const EVIDENCE_STRENGTHS = ['STRONG', 'PARTIAL', 'WEAK'] as const;
export type EvidenceStrength = (typeof EVIDENCE_STRENGTHS)[number];

/** AI suggestions are proposals until a user decides (D-281). Mirrors the Prisma enum. */
export const EVIDENCE_SUGGESTION_STATUSES = ['PROPOSED', 'ACCEPTED', 'REJECTED'] as const;
export type EvidenceSuggestionStatus = (typeof EVIDENCE_SUGGESTION_STATUSES)[number];
