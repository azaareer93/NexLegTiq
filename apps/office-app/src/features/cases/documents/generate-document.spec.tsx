import type { Locale } from '@nexlegtiq/shared-types';
import { NexProvider } from '@nexlegtiq/shared-ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { GenerateDocumentModal } from './GenerateDocumentModal';
import { outcome, previewDocument } from './use-generation';
import { api, fail, http, ok, server, setupTestServer, signedIn } from '../../../test/render-app';

setupTestServer();

const FILE = '01920000-0000-7000-8000-0000000007f1';
const TEMPLATE = {
  id: '01920000-0000-7000-8000-0000000007a1',
  nameAr: 'إنذار عدلي',
  nameEn: 'Legal notice',
  category: 'LEGAL_NOTICE',
  language: 'AR',
  country: null,
  isPlatform: true,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};
const JOB = {
  id: '01920000-0000-7000-8000-0000000007b1',
  fileId: FILE,
  templateId: TEMPLATE.id,
  templateName: 'إنذار عدلي',
  format: 'DOCX',
  status: 'QUEUED',
  documentId: null,
  errorCode: null,
  missingFields: [],
  createdAt: '2026-12-21T10:00:00.000Z',
  completedAt: null,
};
const MISSING = '<span class="nlq-missing">__________</span>';

function renderModal(locale: Locale = 'en') {
  signedIn();
  const onClose = vi.fn();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <NexProvider userLocale={locale}>
        <GenerateDocumentModal fileId={FILE} onClose={onClose} />
      </NexProvider>
    </QueryClientProvider>,
  );
  return onClose;
}

function useTemplateApi(jobStatus: 'READY' | 'FAILED' = 'READY') {
  const previews: unknown[] = [];
  const jobs: unknown[] = [];
  server.use(
    http.get(api('templates'), () =>
      Response.json({
        success: true,
        data: [TEMPLATE],
        meta: {
          timestamp: '2026-12-21T10:00:00.000Z',
          requestId: 'req-12345678',
          pagination: { page: 1, limit: 100, total: 1, totalPages: 1, hasMore: false },
        },
      }),
    ),
    http.post(api(`cases/${FILE}/generated-documents/preview`), async ({ request }) => {
      const body = (await request.json()) as { overrides: Record<string, string> };
      previews.push(body);
      const name = body.overrides['client.nationalId'];
      return ok({
        html: `<p>${name ? `<bdi>${name}</bdi>` : MISSING}</p>`,
        fields: ['client.nationalId'],
        missingFields: name ? [] : ['client.nationalId'],
      });
    }),
    http.post(api(`cases/${FILE}/generated-documents`), async ({ request }) => {
      jobs.push(await request.json());
      return ok(JOB, 202);
    }),
    http.get(api(`cases/${FILE}/generated-documents/${JOB.id}`), () =>
      ok({
        ...JOB,
        status: jobStatus,
        errorCode: jobStatus === 'FAILED' ? 'BIZ-007' : null,
        documentId: jobStatus === 'READY' ? FILE : null,
      }),
    ),
  );
  return { previews, jobs };
}

async function pickTemplate() {
  fireEvent.mouseDown(within(await screen.findByTestId('generate-template')).getByRole('combobox'));
  fireEvent.click(await screen.findByTitle('Legal notice · Legal notice'));
}

describe('previewDocument', () => {
  it('should write the preview in the template direction, run nothing and mark missing fields', () => {
    const page = previewDocument(`<p>${MISSING}</p>`, 'AR');
    expect(page).toContain('dir="rtl"');
    expect(page).toContain("default-src 'none'");
    expect(page).toContain('.nlq-missing{');
    expect(previewDocument('<p>x</p>', 'EN')).toContain('dir="ltr"');
  });
});

describe('outcome', () => {
  it('should run while starting or queued, fail with the job code, and give up on a stuck job', () => {
    expect(outcome(true, undefined, false)).toEqual({ running: true, failed: null });
    expect(outcome(false, { status: 'QUEUED', errorCode: null }, false)).toEqual({
      running: true,
      failed: null,
    });
    expect(outcome(false, { status: 'QUEUED', errorCode: null }, true)).toEqual({
      running: false,
      failed: 'SYS-001',
    });
    expect(outcome(false, { status: 'FAILED', errorCode: 'BIZ-007' }, false)).toEqual({
      running: false,
      failed: 'BIZ-007',
    });
    expect(outcome(false, { status: 'READY', errorCode: null }, false)).toEqual({
      running: false,
      failed: null,
    });
  });
});

describe('Generate from template (D-283, D-284)', { timeout: 40_000 }, () => {
  it('should preview, take a value for a missing field, generate a DOCX and close when it is ready', async () => {
    const { previews, jobs } = useTemplateApi();
    const onClose = renderModal();
    await pickTemplate();

    const missing = await screen.findByTestId('generate-missing');
    expect(within(missing).getByText('Fields without a value')).toBeTruthy();
    const preview = screen.getByTestId<HTMLIFrameElement>('generate-preview');
    await waitFor(() => expect(preview.getAttribute('srcdoc')).toContain('nlq-missing'));
    expect(preview.getAttribute('sandbox')).toBe('');

    fireEvent.change(screen.getByTestId('override-client.nationalId'), {
      target: { value: ' 123456789 ' },
    });
    fireEvent.click(screen.getByTestId('generate-refresh'));
    await waitFor(() => expect(previews).toHaveLength(2));
    expect(previews[1]).toEqual({
      templateId: TEMPLATE.id,
      overrides: { 'client.nationalId': '123456789' },
    });
    expect(await within(missing).findByText('Every field has a value.')).toBeTruthy();

    fireEvent.click(within(screen.getByTestId('generate-format')).getByText('DOCX'));
    fireEvent.click(screen.getByTestId('generate-confirm'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(jobs).toEqual([
      { templateId: TEMPLATE.id, overrides: { 'client.nationalId': '123456789' }, format: 'DOCX' },
    ]);
  });

  it('should say why a generation failed, in Arabic', async () => {
    useTemplateApi('FAILED');
    const onClose = renderModal('ar');
    fireEvent.mouseDown(
      within(await screen.findByTestId('generate-template')).getByRole('combobox'),
    );
    fireEvent.click(await screen.findByTitle(/^إنذار عدلي · /));
    await screen.findByTestId('generate-missing');
    fireEvent.click(screen.getByTestId('generate-confirm'));
    expect(await screen.findByTestId('generate-failed')).toBeTruthy();
    expect(screen.getByText('تعذّر إنشاء المستند.')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('should show why the preview failed and not offer to generate', async () => {
    useTemplateApi();
    server.use(
      http.post(api(`cases/${FILE}/generated-documents/preview`), () => fail(404, 'RES-001')),
    );
    renderModal();
    await pickTemplate();
    expect(await screen.findByText("We couldn't find what you're looking for.")).toBeTruthy();
    expect(screen.getByTestId('generate-confirm').hasAttribute('disabled')).toBe(true);
  });

  it('should send what is typed even before the preview is updated', async () => {
    const { jobs } = useTemplateApi();
    renderModal();
    await pickTemplate();
    fireEvent.change(await screen.findByTestId('override-client.nationalId'), {
      target: { value: '987' },
    });
    fireEvent.click(screen.getByTestId('generate-confirm'));
    await waitFor(() => expect(jobs).toHaveLength(1));
    expect(jobs[0]).toMatchObject({ overrides: { 'client.nationalId': '987' }, format: 'PDF' });
  });
});
