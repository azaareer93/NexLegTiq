import { templatesApi } from '@nexlegtiq/shared-api-client';
import type {
  DocumentTemplateSummary,
  GeneratedDocumentPreview,
  MergeOverrides,
} from '@nexlegtiq/shared-contracts';
import { ApiErrorAlert, Bdi, useApiErrorHandler, useLanguage } from '@nexlegtiq/shared-ui';
import { mergeFieldLabel } from '@nexlegtiq/shared-ui/template-editor';
import { useQuery } from '@tanstack/react-query';
import {
  Alert,
  App,
  Button,
  Flex,
  Form,
  Input,
  Modal,
  Radio,
  Select,
  Spin,
  Typography,
} from 'antd';
import type { FormInstance } from 'antd';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { generated, previewDocument, typedOverrides, useGeneration } from './use-generation';
import type { Format } from './use-generation';
import { apiClient } from '../../auth';

const templates = templatesApi(apiClient);

/** The fields still without a value: an input each (kept once filled), applied to the preview on "Update preview". */
function MissingFields({
  form,
  asked,
  preview,
  disabled,
  onApply,
}: {
  readonly form: FormInstance;
  readonly asked: readonly string[];
  readonly preview: GeneratedDocumentPreview | undefined;
  readonly disabled: boolean;
  readonly onApply: () => void;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  if (asked.length === 0) return null;
  const missing = (preview?.missingFields.length ?? 0) > 0;
  return (
    <Alert
      type={missing ? 'warning' : 'success'}
      title={t(missing ? 'documents.generate.missingTitle' : 'documents.generate.noMissing')}
      description={
        <Form form={form} layout="vertical" disabled={disabled} onFinish={onApply}>
          <Typography.Paragraph type="secondary">
            {t('documents.generate.missingHint')}
          </Typography.Paragraph>
          {asked.map((field) => (
            <Form.Item key={field} name={field} label={mergeFieldLabel(t, field)}>
              <Input dir="auto" maxLength={2000} data-testid={`override-${field}`} />
            </Form.Item>
          ))}
          <Button htmlType="submit" data-testid="generate-refresh">
            {t('documents.generate.refresh')}
          </Button>
        </Form>
      }
      data-testid="generate-missing"
    />
  );
}

/** The template filled from the file, as it will print. */
function PreviewFrame({
  html,
  template,
  loading,
}: {
  readonly html: string | undefined;
  readonly template: DocumentTemplateSummary | undefined;
  readonly loading: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Spin spinning={loading}>
      <Typography.Text strong>{t('documents.generate.preview')}</Typography.Text>
      <iframe
        title={t('documents.generate.previewFrame')}
        sandbox=""
        srcDoc={html !== undefined && template ? previewDocument(html, template.language) : ''}
        style={{
          inlineSize: '100%',
          blockSize: 420,
          border: '1px solid rgba(0, 0, 0, 0.15)',
          borderRadius: 8,
          background: '#fff',
        }}
        data-testid="generate-preview"
      />
    </Spin>
  );
}

/** Progress while the job runs, or why it failed. */
function GenerationStatus({
  running,
  failed,
}: {
  readonly running: boolean;
  readonly failed: string | null;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const { translateKey } = useApiErrorHandler();
  if (running) {
    return (
      <Flex gap={8} align="center" role="status" data-testid="generate-progress">
        <Spin size="small" />
        <Typography.Text>{t('documents.generate.progress')}</Typography.Text>
      </Flex>
    );
  }
  if (!failed) return null;
  return (
    <Alert
      type="error"
      title={t('documents.generate.failed')}
      description={translateKey(`errors.${failed}`)}
      data-testid="generate-failed"
    />
  );
}

/**
 * File → Documents → "Generate from template" (D-283, D-284): pick a template, see it filled from the file with the
 * fields that have no value highlighted, type values for them, choose PDF or DOCX, then wait while the job runs; the
 * document appears in the list when it is READY.
 */
export function GenerateDocumentModal({
  fileId,
  onClose,
}: {
  readonly fileId: string;
  readonly onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { locale } = useLanguage();
  const { message } = App.useApp();
  const { notify } = useApiErrorHandler();
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [format, setFormat] = useState<Format>('PDF');
  /** Overrides sent with the preview and the job: applied with "Update preview". */
  const [overrides, setOverrides] = useState<MergeOverrides>({});
  /** Every field found missing for this template, so its input stays once it is filled. */
  const [asked, setAsked] = useState<readonly string[]>([]);
  const [form] = Form.useForm<Record<string, string>>();
  const { start, abandon, running, failed } = useGeneration(fileId, () => {
    void message.success(t('documents.generate.ready'));
    onClose();
  });

  const library = useQuery({
    queryKey: ['templates', 'list', { limit: '100' }],
    queryFn: ({ signal }) => templates.list({ limit: '100' }, signal),
  });
  const preview = useQuery({
    queryKey: ['generated-documents', fileId, 'preview', templateId, overrides],
    queryFn: ({ signal }) =>
      generated.preview(fileId, { templateId: templateId ?? '', overrides }, signal),
    enabled: templateId !== null,
  });
  const missingNow = preview.data?.missingFields;
  useEffect(() => {
    if (missingNow) setAsked((current) => [...new Set([...current, ...missingNow])]);
  }, [missingNow]);

  const pick = (id: string) => {
    setTemplateId(id);
    setOverrides({});
    setAsked([]);
    form.resetFields();
    start.reset();
  };
  const applyTyped = () => {
    const typed = typedOverrides(form);
    setOverrides(typed);
    return typed;
  };
  const name = (row: DocumentTemplateSummary) =>
    locale === 'en' ? (row.nameEn ?? row.nameAr) : row.nameAr;

  return (
    <Modal
      open
      width={960}
      title={t('documents.generate.title')}
      okText={t('documents.generate.submit')}
      cancelText={t('common.actions.cancel')}
      okButtonProps={{
        disabled: !preview.data || running,
        loading: running,
        'data-testid': 'generate-confirm',
      }}
      onOk={() =>
        templateId &&
        // What is typed now, applied or not: the preview catches up with it.
        start.mutate({ templateId, overrides: applyTyped(), format }, { onError: notify })
      }
      onCancel={() => {
        abandon();
        onClose();
      }}
      maskClosable={!running}
      destroyOnHidden
    >
      <Flex vertical gap={16} data-testid="generate-document">
        <Flex gap={16} wrap align="end">
          <Form.Item label={t('documents.generate.template')} style={{ flex: 1, margin: 0 }}>
            <Select
              showSearch
              optionFilterProp="search"
              loading={library.isPending}
              placeholder={t('documents.generate.templatePlaceholder')}
              aria-label={t('documents.generate.template')}
              value={templateId}
              onChange={pick}
              disabled={running}
              options={(library.data?.items ?? []).map((item) => ({
                value: item.id,
                label: (
                  <>
                    <Bdi>{name(item)}</Bdi> · {t(`enums.templateCategory.${item.category}`)}
                  </>
                ),
                title: `${name(item)} · ${t(`enums.templateCategory.${item.category}`)}`,
                search: name(item),
              }))}
              data-testid="generate-template"
            />
          </Form.Item>
          <Form.Item label={t('documents.generate.format')} style={{ margin: 0 }}>
            <Radio.Group
              value={format}
              onChange={(event) => setFormat(event.target.value as Format)}
              disabled={running}
              optionType="button"
              options={[
                { value: 'PDF', label: 'PDF' },
                { value: 'DOCX', label: 'DOCX' },
              ]}
              data-testid="generate-format"
            />
          </Form.Item>
        </Flex>
        {preview.isError ? <ApiErrorAlert error={preview.error} /> : null}
        <MissingFields
          form={form}
          asked={asked}
          preview={preview.data}
          disabled={running}
          onApply={applyTyped}
        />
        {templateId ? (
          <PreviewFrame
            html={preview.data?.html}
            template={library.data?.items.find((item) => item.id === templateId)}
            loading={preview.isFetching}
          />
        ) : null}
        <GenerationStatus running={running} failed={failed} />
      </Flex>
    </Modal>
  );
}
