import { screen } from '@testing-library/react';
import axe from 'axe-core';

import { renderApp, setupTestServer, setViewport, signedIn } from '../../test/render-app';

setupTestServer();

const SLOW = 60_000;

// Its own file on purpose: after the shell spec's 75+ renders, what they leave in the document makes one axe scan four
// times slower (3 s alone, 14 s there), and it timed out on a loaded CI runner.
describe('shell accessibility', () => {
  it.each([
    ['ar', 1280],
    ['en', 1280],
    ['ar', 390],
  ] as const)(
    'should be accessible in %s at %i px',
    async (locale, width) => {
      setViewport(width);
      signedIn({ uiLanguage: locale === 'ar' ? 'AR' : 'EN', emailVerified: false });
      renderApp('/');
      await screen.findByTestId('page-dashboard');
      const { violations } = await axe.run(document.body, {
        rules: { 'color-contrast': { enabled: false } },
      });
      expect(
        violations.map(
          (violation) =>
            `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`,
        ),
      ).toEqual([]);
    },
    SLOW,
  );
});
