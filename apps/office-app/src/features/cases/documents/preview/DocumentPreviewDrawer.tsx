import { DownloadOutlined } from '@ant-design/icons';
import {
  isApiError,
  LoadingSkeleton,
  StatusTag,
  useApiErrorHandler,
  useCan,
} from '@nexlegtiq/shared-ui';
import { Button, Drawer, Flex, Tabs } from 'antd';
import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { openDownload } from './open-download';
import { PreviewPane } from './PreviewPane';
import { QueryError } from './QueryError';
import { TextPane } from './TextPane';
import type { TextPassage } from './TextPane';
import { useDocumentDetail, useDownloadDocument } from './use-document-preview';
import { VersionsPane } from './VersionsPane';
import { useAiUsage } from '../../../ai/use-ai';
import { STATUS_TONE } from '../document-upload';

const ContractAnalysisPane = lazy(async () => ({
  default: (await import('./ContractAnalysisPane')).ContractAnalysisPane,
}));

/** The AI tab shows for `use:ai` while AI is on for the office (D-285); usage answers AI-005 when it is off. */
function useShowsAi(): boolean {
  const mayUseAi = useCan('use:ai');
  const usage = useAiUsage(mayUseAi);
  return mayUseAi && !(isApiError(usage.error) && usage.error.code === 'AI-005');
}

type TabKey = 'preview' | 'text' | 'versions' | 'analysis';

/**
 * A document opened from the Documents tab (D-143): preview, extracted text and versions, and a download of the current
 * version. Tabs mount when first shown, so a preview, a text page and a download link (each an audit row, D-128) are
 * asked for only when the user looks at them. With a `passage` it opens on the text, at that passage (D-290).
 */
export function DocumentPreviewDrawer({
  fileId,
  documentId,
  canUpload,
  passage,
  onClose,
}: {
  readonly fileId: string;
  readonly documentId: string;
  readonly canUpload: boolean;
  readonly passage?: TextPassage;
  readonly onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { notify } = useApiErrorHandler();
  const detail = useDocumentDetail(fileId, documentId);
  const download = useDownloadDocument();
  const [tab, setTab] = useState<TabKey>(passage ? 'text' : 'preview');
  const showsAi = useShowsAi();
  const document = detail.data;
  const body = () => {
    if (detail.isError) {
      return <QueryError error={detail.error} onRetry={() => void detail.refetch()} />;
    }
    if (!document) return <LoadingSkeleton rows={6} />;
    return (
      <Tabs
        activeKey={tab}
        onChange={(key) => setTab(key as TabKey)}
        destroyOnHidden={false}
        items={[
          {
            key: 'preview',
            label: t('documents.preview.tabs.preview'),
            children: <PreviewPane document={document} />,
          },
          {
            key: 'text',
            label: t('documents.preview.tabs.text'),
            children: (
              <TextPane key={document.currentVersion} document={document} passage={passage} />
            ),
          },
          {
            key: 'versions',
            label: t('documents.preview.tabs.versions'),
            children: <VersionsPane fileId={fileId} document={document} canUpload={canUpload} />,
          },
          ...(showsAi
            ? [
                {
                  key: 'analysis',
                  label: t('documents.preview.tabs.analysis'),
                  children: (
                    <Suspense fallback={<LoadingSkeleton rows={6} />}>
                      <ContractAnalysisPane key={document.currentVersion} document={document} />
                    </Suspense>
                  ),
                },
              ]
            : []),
        ]}
      />
    );
  };
  return (
    <Drawer
      open
      onClose={onClose}
      size="large"
      destroyOnHidden
      title={
        document ? (
          <Flex gap={8} align="center" wrap>
            <bdi>{document.name}</bdi>
            <StatusTag tone={STATUS_TONE[document.status]}>
              {t(`enums.documentStatus.${document.status}`)}
            </StatusTag>
          </Flex>
        ) : (
          t('documents.preview.loading')
        )
      }
      extra={
        document ? (
          <Button
            icon={<DownloadOutlined />}
            loading={download.isPending}
            onClick={() =>
              download.mutate(document.id, {
                onSuccess: (url) => openDownload(url),
                onError: notify,
              })
            }
            data-testid="document-download"
          >
            {t('documents.preview.download')}
          </Button>
        ) : null
      }
      data-testid="document-preview-drawer"
    >
      {body()}
    </Drawer>
  );
}
