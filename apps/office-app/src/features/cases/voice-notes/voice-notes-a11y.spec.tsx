import { permissionsFor } from '@nexlegtiq/shared-types';
import { fireEvent, screen } from '@testing-library/react';
import axe from 'axe-core';

import { CASE_FILE } from '../../../test/case-file';
import { fakeMicrophone, noMicrophone } from '../../../test/fake-recorder';
import {
  api,
  http,
  ok,
  renderApp,
  server,
  setupTestServer,
  setViewport,
  signedIn,
} from '../../../test/render-app';

setupTestServer();
afterEach(noMicrophone);

const violations = async (element: Element) =>
  (
    await axe.run(element, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    })
  ).violations.map((v) => v.id);

it.each(['en', 'ar'] as const)(
  'should have no accessibility violations in the voice notes, idle and recording (%s)',
  async (locale) => {
    fakeMicrophone();
    setViewport(1280);
    signedIn({
      uiLanguage: locale === 'ar' ? 'AR' : 'EN',
      permissions: [...permissionsFor('OFFICE_MANAGER')],
    });
    server.use(
      http.get(api(`cases/${CASE_FILE.id}`), () => ok(CASE_FILE)),
      http.get(api(`cases/${CASE_FILE.id}/notes`), () => ok([])),
      http.get(api(`cases/${CASE_FILE.id}/voice-notes`), () =>
        ok([
          {
            id: '01920000-0000-7000-8000-000000000001',
            filename: 'ملاحظة.webm',
            mimeType: 'audio/webm',
            sizeBytes: 2048,
            durationSeconds: 65,
            status: 'FAILED',
            isConfidential: true,
            transcriptStatus: 'NONE',
            author: { id: CASE_FILE.responsibleLawyer.id, fullName: 'Sami Nasser' },
            canDelete: true,
            canRetry: true,
            transcriptErrorCode: null,
            canTranscribe: false,
            createdAt: '2026-12-22T07:00:00.000Z',
          },
        ]),
      ),
    );
    renderApp(`/cases/${CASE_FILE.id}?tab=notes`, locale);
    const section = await screen.findByTestId('voice-notes', {}, { timeout: 20_000 });
    await screen.findByTestId('voice-01920000-0000-7000-8000-000000000001');
    expect(await violations(section)).toEqual([]);
    fireEvent.click(screen.getByTestId('voice-record'));
    const stop = await screen.findByTestId('voice-stop');
    expect(document.activeElement).toBe(stop);
    expect(await violations(section)).toEqual([]);
  },
  60_000,
);
