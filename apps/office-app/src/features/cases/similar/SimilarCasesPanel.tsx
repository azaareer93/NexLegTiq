import { casesApi } from '@nexlegtiq/shared-api-client';
import type { SimilarCase } from '@nexlegtiq/shared-contracts';
import {
  AiDisclaimer,
  ApiErrorAlert,
  Bdi,
  EmptyState,
  isApiError,
  LoadingSkeleton,
  Ltr,
  useFormat,
} from '@nexlegtiq/shared-ui';
import { useQuery } from '@tanstack/react-query';
import { Card, Flex, List, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../../auth';
import { caseKeys } from '../api/use-cases';
import { useLocalName } from '../api/use-file-types';
import { FileStatusTag, TitleLink } from '../components/case-cells';

const cases = casesApi(apiClient);

/** The office switched AI off, or its plan has none: the panel is not offered. */
const AI_OFF = new Set<string>(['AI-005', 'AUTH-102']);

function SimilarFile({ file }: { readonly file: SimilarCase }) {
  const { t } = useTranslation();
  const format = useFormat();
  const name = useLocalName();
  return (
    <List.Item data-testid={`similar-case-${file.id}`}>
      <Flex vertical gap={8}>
        <TitleLink row={file} />
        <Flex gap={8} wrap align="center">
          <Tag color="blue">
            {t('cases.similar.score', { percent: format.number(file.score * 100, 0) })}
          </Tag>
          <FileStatusTag status={file.status} />
          <Tag>
            <Bdi>{name(file.fileTypeName)}</Bdi>
          </Tag>
          <Typography.Text type="secondary">
            <Ltr>{file.fileNumber}</Ltr>
          </Typography.Text>
          {file.closingDate ? (
            <Typography.Text type="secondary">
              {t('cases.similar.closed', { date: format.date(file.closingDate) })}
            </Typography.Text>
          ) : null}
        </Flex>
      </Flex>
    </List.Item>
  );
}

/** The office's files most similar to this one that the user may see (D-289); nothing while AI is off for the office. */
export function SimilarCasesPanel({
  fileId,
}: {
  readonly fileId: string;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const similar = useQuery({
    queryKey: [...caseKeys.detail(fileId), 'similar'],
    queryFn: ({ signal }) => cases.similar(fileId, signal),
    retry: false,
  });
  if (isApiError(similar.error) && AI_OFF.has(similar.error.code)) return null;
  return (
    <Card title={t('cases.similar.title')} data-testid="similar-cases">
      <Flex vertical gap={12}>
        {similar.isPending ? <LoadingSkeleton rows={3} /> : null}
        {similar.isError ? <ApiErrorAlert error={similar.error} /> : null}
        {similar.data?.length === 0 ? (
          <EmptyState title={t('cases.similar.empty')} description={t('cases.similar.emptyHint')} />
        ) : null}
        {similar.data?.length ? (
          <>
            <List
              size="small"
              dataSource={similar.data}
              rowKey="id"
              renderItem={(file) => <SimilarFile file={file} />}
            />
            <AiDisclaimer />
          </>
        ) : null}
      </Flex>
    </Card>
  );
}
