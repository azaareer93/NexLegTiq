import { PlusOutlined } from '@ant-design/icons';
import type { TemplateListParams } from '@nexlegtiq/shared-api-client';
import type { DocumentTemplateSummary } from '@nexlegtiq/shared-contracts';
import { TEMPLATE_CATEGORIES } from '@nexlegtiq/shared-types';
import {
  Bdi,
  ConfirmModal,
  ErrorState,
  PageHeader,
  StatusTag,
  useApiErrorHandler,
} from '@nexlegtiq/shared-ui';
import { App, Button, Card, Flex, Input, Select, Table, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { TemplateModal } from '../components/TemplateModal';
import { useTemplate, useTemplateMutations, useTemplateName, useTemplates } from '../use-templates';

const PAGE_SIZE = 20;

/** What the editor shows: a new template, or the one being edited (its body loads on opening). */
type Editing = { readonly id: string | null } | null;

/** Name search and the category, language and source filters of the list. */
function TemplateFilters({
  onFilter,
}: {
  readonly onFilter: (key: keyof TemplateListParams, value: string | undefined) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const filter = onFilter;
  return (
    <Flex gap={8} wrap style={{ marginBlockEnd: 16 }}>
      <Input.Search
        allowClear
        placeholder={t('settings.docTemplates.search')}
        aria-label={t('settings.docTemplates.search')}
        onSearch={(value) => filter('search', value.trim() || undefined)}
        style={{ maxInlineSize: 280 }}
        data-testid="templates-search"
      />
      <Select
        allowClear
        placeholder={t('settings.docTemplates.allCategories')}
        aria-label={t('settings.docTemplates.category')}
        style={{ minInlineSize: 200 }}
        onChange={(value?: string) => filter('category', value)}
        options={TEMPLATE_CATEGORIES.map((category) => ({
          value: category,
          label: t(`enums.templateCategory.${category}`),
        }))}
        data-testid="templates-category"
      />
      <Select
        allowClear
        placeholder={t('settings.docTemplates.allLanguages')}
        aria-label={t('settings.docTemplates.language')}
        style={{ minInlineSize: 160 }}
        onChange={(value?: string) => filter('language', value)}
        options={(['AR', 'EN'] as const).map((value) => ({
          value,
          label: t(`enums.officeLanguage.${value}`),
        }))}
      />
      <Select
        allowClear
        placeholder={t('settings.docTemplates.allSources')}
        aria-label={t('settings.docTemplates.source')}
        style={{ minInlineSize: 160 }}
        onChange={(value?: string) => filter('source', value)}
        options={[
          { value: 'PLATFORM', label: t('settings.docTemplates.platform') },
          { value: 'OFFICE', label: t('settings.docTemplates.office') },
        ]}
        data-testid="templates-source"
      />
    </Flex>
  );
}

/** Edit and delete the office's own templates; duplicate any. */
function TemplateActions({
  row,
  duplicating,
  onEdit,
  onDuplicate,
  onDelete,
}: {
  readonly row: DocumentTemplateSummary;
  readonly duplicating: boolean;
  readonly onEdit: () => void;
  readonly onDuplicate: () => void;
  readonly onDelete: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Flex wrap>
      {row.isPlatform ? null : (
        <Button size="small" type="link" onClick={onEdit} data-testid={`template-edit-${row.id}`}>
          {t('common.actions.edit')}
        </Button>
      )}
      <Button
        size="small"
        type="link"
        loading={duplicating}
        onClick={onDuplicate}
        data-testid={`template-duplicate-${row.id}`}
      >
        {t('settings.docTemplates.duplicate')}
      </Button>
      {row.isPlatform ? null : (
        <Button
          size="small"
          type="link"
          danger
          onClick={onDelete}
          data-testid={`template-delete-${row.id}`}
        >
          {t('common.actions.delete')}
        </Button>
      )}
    </Flex>
  );
}

/** The editor of a new template (`id` null) or of one of the office's, once its body is loaded. */
function EditorHost({
  id,
  onClose,
}: {
  readonly id: string | null;
  readonly onClose: () => void;
}): React.JSX.Element {
  const opened = useTemplate(id);
  const loading = id !== null && !opened.data;
  return (
    <TemplateModal
      // A fresh form once the body arrives: its initial values are read once.
      key={loading ? 'loading' : 'ready'}
      template={id ? opened.data : undefined}
      loading={loading}
      loadError={opened.isError ? opened.error : undefined}
      onClose={onClose}
    />
  );
}

/** The list, paginated; the row actions are the page's. */
function TemplatesTable({
  list,
  page,
  onPage,
  duplicating,
  onEdit,
  onDuplicate,
  onDelete,
}: {
  readonly list: ReturnType<typeof useTemplates>;
  readonly page: number;
  readonly onPage: (page: number) => void;
  readonly duplicating: string | undefined;
  readonly onEdit: (row: DocumentTemplateSummary) => void;
  readonly onDuplicate: (row: DocumentTemplateSummary) => void;
  readonly onDelete: (row: DocumentTemplateSummary) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const name = useTemplateName();
  if (list.isError && !list.data) return <ErrorState onRetry={() => void list.refetch()} />;
  return (
    <Table<DocumentTemplateSummary>
      rowKey="id"
      size="small"
      loading={list.isFetching}
      scroll={{ x: true }}
      dataSource={list.data?.items ?? []}
      locale={{ emptyText: t('settings.docTemplates.empty') }}
      pagination={{
        current: page,
        pageSize: PAGE_SIZE,
        total: list.data?.pagination.total ?? 0,
        onChange: onPage,
        hideOnSinglePage: true,
      }}
      columns={[
        {
          key: 'name',
          title: t('settings.docTemplates.name'),
          render: (_, row) => <Bdi>{name(row)}</Bdi>,
        },
        {
          key: 'category',
          title: t('settings.docTemplates.category'),
          render: (_, row) => t(`enums.templateCategory.${row.category}`),
        },
        {
          key: 'language',
          title: t('settings.docTemplates.language'),
          render: (_, row) => t(`enums.officeLanguage.${row.language}`),
        },
        {
          key: 'source',
          title: t('settings.docTemplates.source'),
          render: (_, row) => (
            <StatusTag tone={row.isPlatform ? 'info' : 'neutral'}>
              {t(
                row.isPlatform ? 'settings.docTemplates.platform' : 'settings.docTemplates.office',
              )}
            </StatusTag>
          ),
        },
        {
          key: 'actions',
          title: t('settings.docTemplates.actions'),
          render: (_, row) => (
            <TemplateActions
              row={row}
              duplicating={duplicating === row.id}
              onEdit={() => onEdit(row)}
              onDuplicate={() => onDuplicate(row)}
              onDelete={() => onDelete(row)}
            />
          ),
        },
      ]}
    />
  );
}

/**
 * Settings → Document templates (D-272, D-284), for who manages templates (`edit:any:case`: OM and SL): platform templates
 * (read-only, duplicated to adapt) and the office's own (added, edited and deleted), filtered by name, category,
 * language and source.
 */
export function TemplatesPage(): React.JSX.Element {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const { notify } = useApiErrorHandler();
  const [filters, setFilters] = useState<TemplateListParams>({});
  const [page, setPage] = useState(1);
  const list = useTemplates({ ...filters, page: String(page), limit: String(PAGE_SIZE) });
  const [editing, setEditing] = useState<Editing>(null);
  const [deleting, setDeleting] = useState<DocumentTemplateSummary | null>(null);
  const { duplicate, remove } = useTemplateMutations();

  const filter = (key: keyof TemplateListParams, value: string | undefined) => {
    setFilters((current) => {
      const next = { ...current };
      if (value) next[key] = value;
      else delete next[key];
      return next;
    });
    setPage(1);
  };
  const copy = (row: DocumentTemplateSummary) =>
    duplicate.mutate(row.id, {
      onSuccess: (created) => {
        void message.success(t('settings.docTemplates.duplicated'));
        setEditing({ id: created.id });
      },
      onError: notify,
    });

  return (
    <Flex vertical gap={16} component="section" data-testid="page-templates">
      <PageHeader
        title={t('settings.docTemplates.title')}
        extra={
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => setEditing({ id: null })}
            data-testid="template-add"
          >
            {t('settings.docTemplates.add')}
          </Button>
        }
      />
      <Card>
        <Typography.Paragraph type="secondary">
          {t('settings.docTemplates.hint')}
        </Typography.Paragraph>
        <TemplateFilters onFilter={filter} />
        <TemplatesTable
          list={list}
          page={page}
          onPage={setPage}
          duplicating={duplicate.isPending ? duplicate.variables : undefined}
          onEdit={(row) => setEditing({ id: row.id })}
          onDuplicate={copy}
          onDelete={setDeleting}
        />
      </Card>
      {editing ? (
        <EditorHost key={editing.id ?? 'new'} id={editing.id} onClose={() => setEditing(null)} />
      ) : null}
      <ConfirmModal
        open={deleting !== null}
        danger
        title={t('settings.docTemplates.deleteTitle')}
        confirmText={t('common.actions.delete')}
        loading={remove.isPending}
        onConfirm={() =>
          deleting &&
          remove.mutate(deleting.id, {
            onSuccess: () => void message.success(t('settings.docTemplates.deleted')),
            onError: notify,
            onSettled: () => setDeleting(null),
          })
        }
        onCancel={() => setDeleting(null)}
      >
        {t('settings.docTemplates.deleteBody')}
      </ConfirmModal>
    </Flex>
  );
}
