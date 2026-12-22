import {
  ContractAnalysisSchema,
  CreateContractAnalysisSchema,
} from './contract-analysis.contract.js';

const ID = '01920000-0000-7000-8000-000000000001';

describe('contract analysis contracts (D-282)', () => {
  it('should accept a request in Arabic or English only, not forced by default', () => {
    expect(CreateContractAnalysisSchema.parse({ language: 'AR' })).toEqual({
      language: 'AR',
      force: false,
    });
    expect(CreateContractAnalysisSchema.safeParse({ language: 'FR' }).success).toBe(false);
  });

  it('should accept a stored analysis and refuse a risk score outside 0–100', () => {
    const analysis = {
      id: ID,
      documentId: ID,
      fileId: ID,
      versionNumber: 1,
      language: 'EN',
      jurisdiction: 'PALESTINE',
      riskScore: 70,
      riskLevel: 'HIGH',
      clauses: [{ title: 'Penalty', excerpt: 'pays 50%', risk: 'HIGH', explanation: 'Too high.' }],
      missingClauses: ['Governing law'],
      recommendations: ['Add a governing law clause.'],
      droppedClauses: 0,
      provider: 'fake',
      model: 'fake-1',
      promptVersion: 'contract-analysis.v1',
      chunks: 1,
      createdAt: '2026-12-06T10:00:00.000Z',
    };
    expect(ContractAnalysisSchema.parse(analysis)).toEqual(analysis);
    expect(ContractAnalysisSchema.safeParse({ ...analysis, riskScore: 101 }).success).toBe(false);
  });
});
