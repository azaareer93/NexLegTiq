const { readFileSync } = require('fs');

// Reading the SWC compilation config for the spec files
const swcJestConfig = JSON.parse(readFileSync(`${__dirname}/.spec.swcrc`, 'utf-8'));

// Disable .swcrc look-up by SWC core because we're passing in swcJestConfig ourselves
swcJestConfig.swcrc = false;

module.exports = {
  displayName: 'backend-api',
  preset: '../../jest.preset.js',
  setupFiles: ['<rootDir>/jest.setup.ts'],
  // Database tests run in their own target (`nx run backend-api:integration`, jest.integration.config.cjs).
  testPathIgnorePatterns: ['/node_modules/', '\\.int\\.spec\\.ts$'],
  testEnvironment: 'node',
  transform: {
    '^.+\\.[tj]s$': ['@swc/jest', swcJestConfig],
  },
  moduleFileExtensions: ['ts', 'js', 'html'],
  coverageDirectory: 'test-output/jest/coverage',
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.spec.ts',
    '!src/generated/**',
    '!src/main.ts',
    '!src/worker.ts',
    '!src/rotate-encryption.ts',
  ],
  // D-071 quality gate (enforced when run with --coverage, as CI does)
  coverageThreshold: { global: { lines: 80, branches: 80, functions: 80, statements: 80 } },
};
