import { CreateCourtProcessSchema, UpdateCourtProcessSchema } from '@nexlegtiq/shared-contracts';
import type { CourtProcess } from '@nexlegtiq/shared-contracts';
import type { Jurisdiction } from '@nexlegtiq/shared-types';
import { ApiErrorAlert, useApiErrorHandler } from '@nexlegtiq/shared-ui';
import {
  CourtProcessFields,
  processBody,
  processFormValues,
} from '@nexlegtiq/shared-ui/court-process';
import type { CourtProcessFormValues } from '@nexlegtiq/shared-ui/court-process';
import { App, Form, Modal } from 'antd';
import { useTranslation } from 'react-i18next';

import { parseForm } from '../../auth/forms';
import { useFileTypesList } from '../../file-types/hooks';
import { useProcessMutations } from '../process-hooks';

const FIELDS = ['courtType', 'fileType', 'nameAr', 'nameEn', 'steps'];

/** A platform court process of a country (D-273): created, or edited (the country is fixed). */
export function ProcessModal({
  jurisdiction,
  process,
  onClose,
}: {
  readonly jurisdiction: Jurisdiction;
  /** The process to edit; absent = a new one. */
  readonly process?: CourtProcess;
  readonly onClose: () => void;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const { message } = App.useApp();
  const { translateKey, applyToForm } = useApiErrorHandler();
  const [form] = Form.useForm<CourtProcessFormValues>();
  const { create, update } = useProcessMutations();
  const mutation = process ? update : create;
  const types = useFileTypesList(jurisdiction);
  const fileTypes = (types.data ?? []).map((type) => ({
    value: type.code,
    label: i18n.language === 'ar' ? type.nameAr : type.nameEn,
  }));

  const submit = async (): Promise<void> => {
    try {
      await form.validateFields();
    } catch {
      return;
    }
    const values = processBody(form.getFieldsValue(true) as CourtProcessFormValues);
    try {
      if (process) {
        const body = parseForm(UpdateCourtProcessSchema, values, form, translateKey);
        if (!body) return;
        await update.mutateAsync({ id: process.id, body });
        void message.success(t('admin.processes.updated'));
      } else {
        const input = { ...values, jurisdiction };
        const body = parseForm(CreateCourtProcessSchema, input, form, translateKey);
        if (!body) return;
        await create.mutateAsync(body);
        void message.success(t('admin.processes.created'));
      }
      onClose();
    } catch (error) {
      applyToForm(form, error, FIELDS);
    }
  };

  return (
    <Modal
      open
      width={720}
      title={t(process ? 'admin.processes.editTitle' : 'admin.processes.createTitle')}
      okText={t('common.actions.save')}
      cancelText={t('common.actions.cancel')}
      okButtonProps={{ 'data-testid': 'process-confirm' }}
      confirmLoading={mutation.isPending}
      onOk={() => void submit()}
      onCancel={onClose}
    >
      <Form form={form} layout="vertical" noValidate initialValues={processFormValues(process)}>
        <CourtProcessFields fileTypes={fileTypes} />
      </Form>
      {mutation.isError ? <ApiErrorAlert error={mutation.error} fields={FIELDS} /> : null}
    </Modal>
  );
}
