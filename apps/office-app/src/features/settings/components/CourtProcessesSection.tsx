import { courtProcessesApi } from '@nexlegtiq/shared-api-client';
import { UpdateCourtProcessSchema } from '@nexlegtiq/shared-contracts';
import type { CourtProcess } from '@nexlegtiq/shared-contracts';
import { isErrorCode } from '@nexlegtiq/shared-types';
import {
  ApiErrorAlert,
  Bdi,
  ConfirmModal,
  CourtProcessFields,
  ErrorState,
  isApiError,
  processBody,
  processFormValues,
  StatusTag,
  useApiErrorHandler,
  useFormat,
} from '@nexlegtiq/shared-ui';
import type { CourtProcessFormValues } from '@nexlegtiq/shared-ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card, Form, Modal, Table, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../../auth';
import { useFileTypeLabel, useFileTypes } from '../../cases';

const processes = courtProcessesApi(apiClient);
const KEY = ['office', 'court-processes'] as const;

/** Edit one of the office's own processes; files that started it keep their snapshot (D-273). */
function ProcessModal({
  process,
  onClose,
}: {
  readonly process: CourtProcess;
  readonly onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const types = useFileTypes();
  const typeLabel = useFileTypeLabel(types.data);
  const queryClient = useQueryClient();
  const [form] = Form.useForm<CourtProcessFormValues>();
  const save = useMutation({
    mutationFn: (values: CourtProcessFormValues) =>
      processes.update(process.id, UpdateCourtProcessSchema.parse(processBody(values))),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: KEY });
      onClose();
    },
  });
  const fileTypes = (types.data ?? []).map((type) => ({
    value: type.code,
    label: typeLabel(type.code),
  }));
  // A type deactivated since stays selectable, so saving does not change it.
  if (process.fileType && !fileTypes.some((type) => type.value === process.fileType)) {
    fileTypes.push({ value: process.fileType, label: typeLabel(process.fileType) });
  }
  return (
    <Modal
      open
      width={720}
      title={t('settings.processes.edit')}
      okText={t('common.actions.save')}
      cancelText={t('common.actions.cancel')}
      okButtonProps={{ loading: save.isPending, 'data-testid': 'process-confirm' }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={processFormValues(process)}
        onFinish={() => save.mutate(form.getFieldsValue(true) as CourtProcessFormValues)}
      >
        {save.error ? <ApiErrorAlert error={save.error} /> : null}
        <CourtProcessFields fileTypes={fileTypes} />
      </Form>
    </Modal>
  );
}

/**
 * Settings → Court processes (D-273): the platform processes of the office's country (read-only, copied to adapt) and
 * the office's own copies (edited and deleted). Managed by the office manager, like the rest of the settings page.
 */
export function CourtProcessesSection(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const format = useFormat();
  const { notify, referenceOf } = useApiErrorHandler();
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: KEY, queryFn: ({ signal }) => processes.list({}, signal) });
  const [editing, setEditing] = useState<CourtProcess | null>(null);
  const [deleting, setDeleting] = useState<CourtProcess | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: KEY });
  const copy = useMutation({
    mutationFn: (id: string) => processes.copy(id),
    onSuccess: (created) => {
      refresh();
      setEditing(created);
    },
    onError: notify,
  });
  const remove = useMutation({
    mutationFn: (id: string) => processes.remove(id),
    onSuccess: refresh,
    onError: notify,
    onSettled: () => setDeleting(null),
  });
  const arabic = i18n.language === 'ar';
  return (
    <Card
      title={
        <Typography.Title level={2} style={{ margin: 0 }}>
          {t('settings.processes.title')}
        </Typography.Title>
      }
      data-testid="settings-processes"
    >
      <Typography.Paragraph type="secondary">{t('settings.processes.hint')}</Typography.Paragraph>
      {list.isError ? (
        <ErrorState
          code={
            isApiError(list.error) && isErrorCode(list.error.code) ? list.error.code : undefined
          }
          requestId={referenceOf(list.error)}
          onRetry={() => void list.refetch()}
        />
      ) : null}
      <Table<CourtProcess>
        rowKey="id"
        size="small"
        loading={list.isPending}
        pagination={false}
        scroll={{ x: true }}
        dataSource={list.data ?? []}
        columns={[
          {
            key: 'name',
            title: t('settings.processes.name'),
            render: (_, row) => <Bdi>{arabic ? row.nameAr : row.nameEn}</Bdi>,
          },
          {
            key: 'court',
            title: t('common.courtProcess.courtType'),
            render: (_, row) => t(`enums.courtType.${row.courtType}`),
          },
          {
            key: 'steps',
            title: t('common.processSteps.title'),
            render: (_, row) => format.number(row.steps.length),
          },
          {
            key: 'source',
            title: t('settings.processes.source'),
            render: (_, row) => (
              <StatusTag tone={row.isPlatform ? 'info' : 'neutral'}>
                {t(row.isPlatform ? 'settings.processes.platform' : 'settings.processes.office')}
              </StatusTag>
            ),
          },
          {
            key: 'actions',
            title: t('settings.templates.actions'),
            render: (_, row) =>
              row.isPlatform ? (
                <Button
                  size="small"
                  type="link"
                  loading={copy.isPending && copy.variables === row.id}
                  onClick={() => copy.mutate(row.id)}
                  data-testid={`process-copy-${row.id}`}
                >
                  {t('settings.processes.copy')}
                </Button>
              ) : (
                <>
                  <Button
                    size="small"
                    type="link"
                    onClick={() => setEditing(row)}
                    data-testid={`process-edit-${row.id}`}
                  >
                    {t('common.actions.edit')}
                  </Button>
                  <Button
                    size="small"
                    type="link"
                    danger
                    onClick={() => setDeleting(row)}
                    data-testid={`process-delete-${row.id}`}
                  >
                    {t('common.actions.delete')}
                  </Button>
                </>
              ),
          },
        ]}
      />
      {editing ? <ProcessModal process={editing} onClose={() => setEditing(null)} /> : null}
      <ConfirmModal
        open={deleting !== null}
        danger
        title={t('settings.processes.deleteTitle')}
        confirmText={t('common.actions.delete')}
        loading={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
        onCancel={() => setDeleting(null)}
      >
        {t('settings.processes.deleteBody')}
      </ConfirmModal>
    </Card>
  );
}
