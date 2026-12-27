import { PlusOutlined } from '@ant-design/icons';
import type { AdminTemplateListParams } from '@nexlegtiq/shared-api-client';
import type { DocumentTemplateSummary } from '@nexlegtiq/shared-contracts';
import { TEMPLATE_CATEGORIES } from '@nexlegtiq/shared-types';
import { Bdi, ConfirmModal, useApiErrorHandler } from '@nexlegtiq/shared-ui';
import { App, Button, Flex, Input, Select, Space, Table, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useTemplateMutations, useTemplatesList } from './hooks';
import { TemplateModal } from './TemplateModal';
import { ListError } from '../courts/components/ListError';

const PAGE_SIZE = 20;

/** Name search, category and language. */
function Filters({
  onFilter,
}: {
  readonly onFilter: (key: keyof AdminTemplateListParams, value: string | undefined) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Flex gap={8} wrap>
      <Input.Search
        allowClear
        placeholder={t('admin.templates.search')}
        aria-label={t('admin.templates.search')}
        onSearch={(value) => onFilter('search', value.trim() || undefined)}
        style={{ maxInlineSize: 280 }}
        data-testid="templates-search"
      />
      <Select
        allowClear
        placeholder={t('admin.templates.allCategories')}
        aria-label={t('admin.templates.columns.category')}
        style={{ minInlineSize: 200 }}
        onChange={(value?: string) => onFilter('category', value)}
        options={TEMPLATE_CATEGORIES.map((category) => ({
          value: category,
          label: t(`enums.templateCategory.${category}`),
        }))}
      />
      <Select
        allowClear
        placeholder={t('admin.templates.allLanguages')}
        aria-label={t('admin.templates.columns.language')}
        style={{ minInlineSize: 160 }}
        onChange={(value?: string) => onFilter('language', value)}
        options={(['AR', 'EN'] as const).map((value) => ({
          value,
          label: t(`enums.officeLanguage.${value}`),
        }))}
      />
    </Flex>
  );
}

/** The platform templates, paginated, with edit and delete. */
function TemplatesTable({
  list,
  page,
  onPage,
  onEdit,
  onDelete,
}: {
  readonly list: ReturnType<typeof useTemplatesList>;
  readonly page: number;
  readonly onPage: (page: number) => void;
  readonly onEdit: (row: DocumentTemplateSummary) => void;
  readonly onDelete: (row: DocumentTemplateSummary) => void;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const arabic = i18n.language === 'ar';
  if (list.isError && !list.data) {
    return (
      <ListError error={list.error} onRetry={() => void list.refetch()} testId="templates-error" />
    );
  }
  return (
    <Table<DocumentTemplateSummary>
      rowKey="id"
      size="small"
      loading={list.isFetching}
      scroll={{ x: true }}
      dataSource={list.data?.items ?? []}
      locale={{ emptyText: t('admin.templates.empty') }}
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
          title: t('admin.templates.columns.name'),
          render: (_, row) => <Bdi>{arabic ? row.nameAr : (row.nameEn ?? row.nameAr)}</Bdi>,
        },
        {
          key: 'category',
          title: t('admin.templates.columns.category'),
          render: (_, row) => t(`enums.templateCategory.${row.category}`),
        },
        {
          key: 'language',
          title: t('admin.templates.columns.language'),
          render: (_, row) => t(`enums.officeLanguage.${row.language}`),
        },
        {
          key: 'country',
          title: t('admin.templates.columns.country'),
          render: (_, row) =>
            row.country
              ? t(`enums.jurisdiction.${row.country}`)
              : t('common.templateEditor.anyCountry'),
        },
        {
          key: 'actions',
          title: t('admin.templates.columns.actions'),
          render: (_, row) => (
            <Space>
              <Button
                size="small"
                type="link"
                onClick={() => onEdit(row)}
                data-testid={`template-edit-${row.id}`}
              >
                {t('common.actions.edit')}
              </Button>
              <Button
                size="small"
                type="link"
                danger
                onClick={() => onDelete(row)}
                data-testid={`template-delete-${row.id}`}
              >
                {t('common.actions.delete')}
              </Button>
            </Space>
          ),
        },
      ]}
    />
  );
}

/**
 * `/templates` (D-272, D-284): the platform's document templates — every office reads them and duplicates them to
 * adapt. Added, edited (same editor as the offices') and deleted here; every change is in the platform audit.
 */
export function TemplatesPage(): React.JSX.Element {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const { notify } = useApiErrorHandler();
  const [filters, setFilters] = useState<AdminTemplateListParams>({});
  const [page, setPage] = useState(1);
  const list = useTemplatesList({ ...filters, page: String(page), limit: String(PAGE_SIZE) });
  const [editing, setEditing] = useState<{ readonly id: string | null } | null>(null);
  const [deleting, setDeleting] = useState<DocumentTemplateSummary | null>(null);
  const { remove } = useTemplateMutations();

  const filter = (key: keyof AdminTemplateListParams, value: string | undefined) => {
    setFilters((current) => {
      const next = { ...current };
      if (value) next[key] = value;
      else delete next[key];
      return next;
    });
    setPage(1);
  };
  const confirmDelete = (row: DocumentTemplateSummary) =>
    remove.mutate(row.id, {
      onSuccess: () => void message.success(t('admin.templates.deleted')),
      onError: notify,
      onSettled: () => setDeleting(null),
    });

  return (
    <Flex vertical gap={16} component="section" data-testid="templates-page">
      <Flex gap={12} wrap justify="space-between" align="center">
        <Typography.Title level={1} style={{ margin: 0, fontSize: 24 }}>
          {t('admin.templates.title')}
        </Typography.Title>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => setEditing({ id: null })}
          data-testid="template-new"
        >
          {t('admin.templates.new')}
        </Button>
      </Flex>
      <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
        {t('admin.templates.hint')}
      </Typography.Paragraph>
      <Filters onFilter={filter} />
      <TemplatesTable
        list={list}
        page={page}
        onPage={setPage}
        onEdit={(row) => setEditing({ id: row.id })}
        onDelete={setDeleting}
      />
      {editing ? (
        <TemplateModal key={editing.id ?? 'new'} id={editing.id} onClose={() => setEditing(null)} />
      ) : null}
      <ConfirmModal
        open={deleting !== null}
        danger
        title={t('admin.templates.deleteTitle')}
        confirmText={t('common.actions.delete')}
        loading={remove.isPending}
        onConfirm={() => deleting && confirmDelete(deleting)}
        onCancel={() => setDeleting(null)}
      >
        {t('admin.templates.deleteBody')}
      </ConfirmModal>
    </Flex>
  );
}
