import { CLIENT_TYPES, FILE_STATUSES, TASK_STATUSES } from '@nexlegtiq/shared-types';
import { z } from 'zod';

import { searchText } from './fields.js';

export const SEARCH_TYPES = [
  'cases',
  'clients',
  'parties',
  'documents',
  'tasks',
  'voiceNotes',
] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

/** The groups that search text (document text, voice note transcripts): the overlay's second step (D-240, D-298). */
export const TEXT_SEARCH_TYPES = [
  'documents',
  'voiceNotes',
] as const satisfies readonly SearchType[];

/**
 * `GET /search` (D-167): at least 2 characters; `limit` is per group. `names` is every group but the text ones — the
 * first step of the overlay, whose text follows as `type=text` (documents and voice notes, D-240, D-298).
 */
export const SearchQuerySchema = z.object({
  q: searchText(200).pipe(z.string().min(2, 'validation.tooShort')),
  type: z.enum(['all', 'names', 'text', ...SEARCH_TYPES]).default('all'),
  limit: z.coerce.number().int().min(1).max(20).default(5),
});
export type SearchQuery = z.infer<typeof SearchQuerySchema>;

const FileRefSchema = z.object({ id: z.uuid(), fileNumber: z.string(), title: z.string() });

/** A piece of a document snippet; `match` marks the words the query found (rendered as text, never HTML). */
export const SnippetPartSchema = z.object({ text: z.string(), match: z.boolean() });
export type SnippetPart = z.infer<typeof SnippetPartSchema>;

export const SearchResultsSchema = z.object({
  cases: z.object({
    items: z.array(FileRefSchema.extend({ status: z.enum(FILE_STATUSES) })),
    hasMore: z.boolean(),
  }),
  clients: z.object({
    items: z.array(
      z.object({ id: z.uuid(), displayName: z.string(), clientType: z.enum(CLIENT_TYPES) }),
    ),
    hasMore: z.boolean(),
  }),
  parties: z.object({
    items: z.array(z.object({ id: z.uuid(), name: z.string(), isIndividual: z.boolean() })),
    hasMore: z.boolean(),
  }),
  documents: z.object({
    items: z.array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        file: FileRefSchema,
        snippet: z.array(SnippetPartSchema),
      }),
    ),
    hasMore: z.boolean(),
  }),
  tasks: z.object({
    items: z.array(
      z.object({
        id: z.uuid(),
        title: z.string(),
        status: z.enum(TASK_STATUSES),
        dueDate: z.iso.date().nullable(),
        file: FileRefSchema.nullable(),
      }),
    ),
    hasMore: z.boolean(),
  }),
  /** Voice notes whose transcript matched (D-298), with the matching words. */
  voiceNotes: z.object({
    items: z.array(
      z.object({ id: z.uuid(), file: FileRefSchema, snippet: z.array(SnippetPartSchema) }),
    ),
    hasMore: z.boolean(),
  }),
});
export type SearchResults = z.infer<typeof SearchResultsSchema>;
