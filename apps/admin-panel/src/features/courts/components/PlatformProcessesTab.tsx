import type { CourtProcess } from '@nexlegtiq/shared-contracts';
import { JURISDICTIONS } from '@nexlegtiq/shared-types';
import type { Jurisdiction } from '@nexlegtiq/shared-types';
import { Bdi, StatusTag, useApiErrorHandler, useFormat } from '@nexlegtiq/shared-ui';
import { App, Button, Flex, Select, Space, Table } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ListError } from './ListError';
import { ProcessModal } from './ProcessModal';
import { useProcessesList, useProcessMutations } from '../process-hooks';

/** A country's platform court processes (inactive included): add, edit, deactivate and reactivate (D-273). */
export function PlatformProcessesTab(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const format = useFormat();
  const { message } = App.useApp();
  const { notify } = useApiErrorHandler();
  const [jurisdiction, setJurisdiction] = useState<Jurisdiction>('PALESTINE');
  const [editing, setEditing] = useState<CourtProcess | 'new' | null>(null);
  const list = useProcessesList(jurisdiction);
  const { update } = useProcessMutations();
  const arabic = i18n.language === 'ar';

  const toggle = async (row: CourtProcess): Promise<void> => {
    try {
      await update.mutateAsync({ id: row.id, body: { isActive: !row.isActive } });
      void message.success(
        t(row.isActive ? 'admin.processes.deactivated' : 'admin.processes.activated'),
      );
    } catch (error) {
      notify(error);
    }
  };

  return (
    <section data-testid="platform-processes">
      <Flex gap={12} wrap justify="space-between" style={{ marginBlockEnd: 16 }}>
        <Select<Jurisdiction>
          value={jurisdiction}
          onChange={setJurisdiction}
          options={JURISDICTIONS.map((value) => ({
            value,
            label: t(`enums.jurisdiction.${value}`),
          }))}
          aria-label={t('admin.courts.country')}
          style={{ minInlineSize: 180 }}
        />
        <Button type="primary" onClick={() => setEditing('new')} data-testid="process-new">
          {t('admin.processes.new')}
        </Button>
      </Flex>
      {list.isError ? (
        <ListError
          error={list.error}
          onRetry={() => void list.refetch()}
          testId="processes-error"
        />
      ) : (
        <Table<CourtProcess>
          rowKey="id"
          size="small"
          loading={list.isPending}
          pagination={false}
          scroll={{ x: true }}
          dataSource={list.data ?? []}
          locale={{ emptyText: t('admin.processes.empty') }}
          data-testid="processes-table"
          columns={[
            {
              key: 'name',
              title: t('admin.processes.name'),
              render: (_, row) => <Bdi>{arabic ? row.nameAr : row.nameEn}</Bdi>,
            },
            {
              key: 'type',
              title: t('admin.courts.columns.type'),
              render: (_, row) => t(`enums.courtType.${row.courtType}`),
            },
            {
              key: 'steps',
              title: t('admin.processes.steps'),
              render: (_, row) => format.number(row.steps.length),
            },
            {
              key: 'status',
              title: t('admin.courts.columns.status'),
              render: (_, row) => (
                <StatusTag tone={row.isActive ? 'success' : 'neutral'}>
                  {t(row.isActive ? 'admin.courts.active' : 'admin.courts.inactive')}
                </StatusTag>
              ),
            },
            {
              key: 'actions',
              title: t('admin.courts.columns.actions'),
              render: (_, row) => (
                <Space>
                  <Button
                    size="small"
                    onClick={() => setEditing(row)}
                    data-testid={`process-edit-${row.id}`}
                  >
                    {t('common.actions.edit')}
                  </Button>
                  <Button
                    size="small"
                    onClick={() => void toggle(row)}
                    data-testid={`process-toggle-${row.id}`}
                  >
                    {t(row.isActive ? 'admin.courts.deactivate' : 'admin.courts.activate')}
                  </Button>
                </Space>
              ),
            },
          ]}
        />
      )}
      {editing ? (
        <ProcessModal
          jurisdiction={jurisdiction}
          process={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </section>
  );
}
