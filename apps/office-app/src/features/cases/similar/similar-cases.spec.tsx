import type { SimilarCase } from '@nexlegtiq/shared-contracts';
import type { Locale } from '@nexlegtiq/shared-types';
import { NexProvider } from '@nexlegtiq/shared-ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { MemoryRouter } from 'react-router';

import { SimilarCasesPanel } from './SimilarCasesPanel';
import { api, fail, http, ok, server, setupTestServer, signedIn } from '../../../test/render-app';

setupTestServer();

const FILE = '01920000-0000-7000-8000-0000000001f1';
const NEAR = '01920000-0000-7000-8000-0000000001f2';
const FAR = '01920000-0000-7000-8000-0000000001f3';
const url = api(`cases/${FILE}/similar`);

const similar = (over: Partial<SimilarCase>): SimilarCase => ({
  id: NEAR,
  fileNumber: '2025-LIT-00003',
  title: 'Shop rent claim',
  fileType: 'LITIGATION',
  fileTypeName: { nameAr: 'تقاضٍ', nameEn: 'Litigation' },
  status: 'CLOSED',
  isConfidential: false,
  closingDate: '2025-11-20',
  score: 0.874,
  ...over,
});
const FOUND = [
  similar({}),
  similar({ id: FAR, title: 'Lease renewal', status: 'OPEN', closingDate: null, score: 0.6 }),
];

function renderPanel(locale: Locale = 'en') {
  signedIn();
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <NexProvider userLocale={locale}>
        <MemoryRouter>
          <SimilarCasesPanel fileId={FILE} />
        </MemoryRouter>
      </NexProvider>
    </QueryClientProvider>,
  );
}

describe('SimilarCasesPanel (D-289)', () => {
  it('should list the similar files in the order of the API, linked, with the disclaimer', async () => {
    server.use(http.get(url, () => ok(FOUND)));
    renderPanel();
    const near = await screen.findByTestId(`similar-case-${NEAR}`);
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      `/cases/${NEAR}`,
      `/cases/${FAR}`,
    ]);
    expect(near.textContent).toContain('87% similar');
    expect(near.textContent).toContain('Litigation');
    expect(near.textContent).toContain('Closed 20/11/2025');
    expect(screen.getByTestId(`similar-case-${FAR}`).textContent).not.toContain('Closed');
    expect(screen.getByTestId('ai-disclaimer')).toBeTruthy();
  });

  it('should read right to left in Arabic', async () => {
    server.use(http.get(url, () => ok(FOUND)));
    renderPanel('ar');
    const near = await screen.findByTestId(`similar-case-${NEAR}`);
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByText('ملفات مشابهة')).toBeTruthy();
    expect(near.textContent).toContain('نسبة التشابه 87%');
    expect(within(near).getByText('تقاضٍ')).toBeTruthy();
    expect(within(near).getByText('2025-LIT-00003').closest('[dir="ltr"]')).toBeTruthy();
  });

  it.each(['en', 'ar'] as const)(
    'should have no accessibility violations in %s',
    async (locale) => {
      server.use(http.get(url, () => ok(FOUND)));
      renderPanel(locale);
      await screen.findByTestId(`similar-case-${NEAR}`);
      const results = await axe.run(screen.getByTestId('similar-cases'), {
        rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
      });
      expect(results.violations.map((v) => v.id)).toEqual([]);
    },
  );

  it('should show an empty state when there are none or the file is not indexed yet', async () => {
    server.use(http.get(url, () => ok([])));
    renderPanel();
    expect(await screen.findByText('No similar cases yet')).toBeTruthy();
  });

  it.each(['AI-005', 'AUTH-102'])('should be hidden when AI is off (%s)', async (code) => {
    server.use(http.get(url, () => fail(403, code)));
    renderPanel();
    expect(screen.getByTestId('similar-cases')).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('similar-cases')).toBeNull());
  });

  it('should show any other failure', async () => {
    server.use(http.get(url, () => fail(500, 'SYS-001')));
    renderPanel();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByTestId('similar-cases')).toBeTruthy();
  });
});
