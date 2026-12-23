import type { Document } from '@nexlegtiq/shared-contracts';
import { EmptyState, LoadingSkeleton } from '@nexlegtiq/shared-ui';
import { Alert, Flex, Input, Pagination, Typography } from 'antd';
import { Fragment, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { QueryError } from './QueryError';
import { useDocumentText } from './use-document-preview';

export interface Segment {
  readonly text: string;
  readonly match: boolean;
}

/** The text cut around every case-insensitive occurrence of `query` (regex characters taken literally). */
export function highlight(text: string, query: string): Segment[] {
  const needle = query.trim();
  if (!needle) return [{ text, match: false }];
  const pattern = new RegExp(`(${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'iu');
  // Split with one capturing group: the matches are the odd parts.
  return text
    .split(pattern)
    .map((part, index) => ({ text: part, match: index % 2 === 1 }))
    .filter((segment) => segment.text !== '');
}

/** A quoted passage: offsets in the whole extracted text of one version (D-290). */
export interface TextPassage {
  readonly versionNumber: number;
  readonly start: number;
  readonly end: number;
}

/** Characters in a text page (the API's page size, D-128): a passage's page follows from its offset. */
const PAGE_CHARS = 20_000;

/** The page cut around the part of the passage it holds; a passage may run on to the next page. */
export function cutPassage(text: string, page: number, passage: TextPassage): Segment[] {
  const offset = (page - 1) * PAGE_CHARS;
  const start = Math.max(0, passage.start - offset);
  const end = Math.max(start, passage.end - offset);
  return [
    { text: text.slice(0, start), match: false },
    { text: text.slice(start, end), match: true },
    { text: text.slice(end), match: false },
  ].filter((segment) => segment.text !== '');
}

const ofVersion = (passage: TextPassage | undefined, version: number): TextPassage | undefined =>
  passage?.versionNumber === version ? passage : undefined;

const pageOf = (passage: TextPassage | undefined): number =>
  passage ? Math.floor(passage.start / PAGE_CHARS) + 1 : 1;

/** A search marks its matches; without one the passage is marked. */
const segmentsOf = (text: string, page: number, query: string, passage?: TextPassage): Segment[] =>
  passage && !query.trim() ? cutPassage(text, page, passage) : highlight(text, query);

const reveal = (mark: HTMLElement | null) => mark?.scrollIntoView({ block: 'center' });

function OlderPassage({ shown }: { readonly shown: boolean }) {
  const { t } = useTranslation();
  if (!shown) return null;
  return (
    <Alert
      type="info"
      showIcon
      title={t('documents.preview.passageOlder')}
      data-testid="document-passage-older"
    />
  );
}

/** The page's text with its marks; `revealed` scrolls to the marked passage. */
function TextBody({
  segments,
  revealed,
}: {
  readonly segments: readonly Segment[];
  readonly revealed: boolean;
}) {
  return (
    <div
      style={{
        whiteSpace: 'pre-wrap',
        unicodeBidi: 'plaintext',
        textAlign: 'start',
        lineHeight: 1.9,
      }}
      data-testid="document-text"
    >
      {segments.map((segment, index) =>
        segment.match ? (
          <mark key={index} ref={revealed ? reveal : undefined}>
            {segment.text}
          </mark>
        ) : (
          <Fragment key={index}>{segment.text}</Fragment>
        ),
      )}
    </div>
  );
}

/**
 * The Text tab (D-143): the current version's extracted text, 20,000 characters a page (D-128), with the page's matches
 * marked. Each paragraph takes its own direction from its first strong letter (`unicode-bidi: plaintext`) and aligns to
 * its own start, so Arabic reads right to left and English left to right whatever the interface language. The drawer
 * mounts it per version, so a new version starts again on page 1. A `passage` of this version is shown marked, on its own
 * page, until the user searches; one of an older version cannot be placed in the text, which is said.
 */
export function TextPane({
  document,
  passage,
}: {
  readonly document: Document;
  readonly passage?: TextPassage;
}): React.JSX.Element {
  const { t } = useTranslation();
  const quoted = ofVersion(passage, document.currentVersion);
  const [page, setPage] = useState(() => pageOf(quoted));
  const [query, setQuery] = useState('');
  const text = useDocumentText(document, page);
  const revealed = quoted !== undefined && !query.trim();
  const segments = useMemo(
    () => segmentsOf(text.data?.text ?? '', page, query, quoted),
    [text.data, page, query, quoted],
  );
  const matches = segments.filter((segment) => segment.match).length;
  if (text.isError) return <QueryError error={text.error} onRetry={() => void text.refetch()} />;
  if (!text.data) return <LoadingSkeleton rows={6} />;
  if (text.data.totalPages === 0) {
    return (
      <EmptyState
        title={t(
          text.data.ocrStatus === 'PENDING'
            ? 'documents.preview.textPending'
            : 'documents.preview.textNone',
        )}
      />
    );
  }
  return (
    <Flex vertical gap={12}>
      <OlderPassage shown={passage !== undefined && quoted === undefined} />
      <Flex gap={12} align="center" wrap>
        <Input.Search
          allowClear
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('documents.preview.search')}
          aria-label={t('documents.preview.search')}
          style={{ maxInlineSize: 320 }}
          data-testid="document-text-search"
        />
        {query.trim() ? (
          <Typography.Text type="secondary" role="status" data-testid="document-text-matches">
            {t('documents.preview.matches', { count: matches })}
          </Typography.Text>
        ) : null}
      </Flex>
      <TextBody segments={segments} revealed={revealed} />
      {text.data.totalPages > 1 ? (
        <nav aria-label={t('documents.preview.textPages')}>
          <Pagination
            simple
            current={page}
            total={text.data.totalPages}
            pageSize={1}
            onChange={setPage}
            data-testid="document-text-pages"
          />
        </nav>
      ) : null}
    </Flex>
  );
}
