import {
  DocumentTemplateSchema,
  DocumentTemplateSummarySchema,
  GeneratedDocumentPreviewSchema,
  GeneratedDocumentSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  AdminDocumentTemplateQuery,
  CreateDocumentTemplateRequest,
  DocumentTemplate,
  DocumentTemplateQuery,
  DocumentTemplateSummary,
  DuplicateDocumentTemplateRequest,
  GenerateDocumentPreviewRequest,
  GenerateDocumentRequest,
  GeneratedDocument,
  GeneratedDocumentPreview,
  UpdateDocumentTemplateRequest,
} from '@nexlegtiq/shared-contracts';

import type { ApiClient, Page } from './api-client.js';

/** Query parameters as they travel in the query string. */
export type TemplateListParams = Partial<Record<keyof DocumentTemplateQuery, string>>;
export type AdminTemplateListParams = Partial<Record<keyof AdminDocumentTemplateQuery, string>>;

const id = encodeURIComponent;

/** CRUD over one templates path (`templates` for the office, `admin/templates` for the platform, D-272). */
function templateCrud(client: ApiClient, base: string) {
  const one = (templateId: string) => `${base}/${id(templateId)}`;
  return {
    list: (
      query: TemplateListParams,
      signal?: AbortSignal,
    ): Promise<Page<DocumentTemplateSummary>> =>
      client.requestPage(
        { method: 'GET', path: base, query, signal },
        DocumentTemplateSummarySchema,
      ),
    get: (templateId: string, signal?: AbortSignal): Promise<DocumentTemplate> =>
      client.request({ method: 'GET', path: one(templateId), signal }, DocumentTemplateSchema),
    create: (body: CreateDocumentTemplateRequest): Promise<DocumentTemplate> =>
      client.request({ method: 'POST', path: base, body }, DocumentTemplateSchema),
    update: (templateId: string, body: UpdateDocumentTemplateRequest): Promise<DocumentTemplate> =>
      client.request({ method: 'PATCH', path: one(templateId), body }, DocumentTemplateSchema),
    remove: (templateId: string): Promise<void> =>
      client.request({ method: 'DELETE', path: one(templateId) }),
  };
}

/** The office's template library: platform templates (read-only, duplicated to change) and its own (D-272). */
export function templatesApi(client: ApiClient) {
  return {
    ...templateCrud(client, 'templates'),
    duplicate: (
      templateId: string,
      body: DuplicateDocumentTemplateRequest = {},
    ): Promise<DocumentTemplate> =>
      client.request(
        { method: 'POST', path: `templates/${id(templateId)}/duplicate`, body },
        DocumentTemplateSchema,
      ),
  };
}

/** Platform admin: the platform templates every office reads (D-272). */
export function adminTemplatesApi(client: ApiClient) {
  return templateCrud(client, 'admin/templates');
}

/** Generating a document of a file from a template (D-283): preview, queue the job, poll it. */
export function generatedDocumentsApi(client: ApiClient) {
  const base = (fileId: string) => `cases/${id(fileId)}/generated-documents`;
  return {
    preview: (
      fileId: string,
      body: GenerateDocumentPreviewRequest,
      signal?: AbortSignal,
    ): Promise<GeneratedDocumentPreview> =>
      client.request(
        { method: 'POST', path: `${base(fileId)}/preview`, body, signal },
        GeneratedDocumentPreviewSchema,
      ),
    generate: (fileId: string, body: GenerateDocumentRequest): Promise<GeneratedDocument> =>
      client.request({ method: 'POST', path: base(fileId), body }, GeneratedDocumentSchema),
    get: (fileId: string, jobId: string, signal?: AbortSignal): Promise<GeneratedDocument> =>
      client.request(
        { method: 'GET', path: `${base(fileId)}/${id(jobId)}`, signal },
        GeneratedDocumentSchema,
      ),
  };
}
