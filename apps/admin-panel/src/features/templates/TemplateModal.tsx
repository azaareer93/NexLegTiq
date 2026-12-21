import {
  CreateDocumentTemplateSchema,
  MERGE_FIELD_PATHS,
  UpdateDocumentTemplateSchema,
} from '@nexlegtiq/shared-contracts';
import { ApiErrorAlert, LoadingSkeleton, useApiErrorHandler } from '@nexlegtiq/shared-ui';
import {
  TemplateFields,
  templateBody,
  templateFormValues,
} from '@nexlegtiq/shared-ui/template-editor';
import type { TemplateFormValues } from '@nexlegtiq/shared-ui/template-editor';
import { App, Form, Modal } from 'antd';
import { useTranslation } from 'react-i18next';

import { useTemplate, useTemplateMutations } from './hooks';
import { parseForm } from '../auth/forms';

const FIELDS = ['nameAr', 'nameEn', 'category', 'language', 'country', 'body'];

/**
 * A platform template (D-272, D-284): created (`id` null) or edited once its body is loaded, in the same editor as the
 * offices'. The API sanitizes the body; its field errors show under their field.
 */
export function TemplateModal({
  id,
  onClose,
}: {
  readonly id: string | null;
  readonly onClose: () => void;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const { message } = App.useApp();
  const { translateKey, applyToForm } = useApiErrorHandler();
  const [form] = Form.useForm<TemplateFormValues>();
  const opened = useTemplate(id);
  const { create, update } = useTemplateMutations();
  const mutation = id ? update : create;
  const loading = id !== null && !opened.data;

  const submit = async (): Promise<void> => {
    try {
      await form.validateFields();
    } catch {
      return;
    }
    const values = templateBody(form.getFieldsValue(true) as TemplateFormValues);
    try {
      if (id) {
        const body = parseForm(UpdateDocumentTemplateSchema, values, form, translateKey);
        if (!body) return;
        await update.mutateAsync({ id, body });
        void message.success(t('admin.templates.updated'));
      } else {
        const input = {
          ...values,
          nameEn: values.nameEn ?? undefined,
          country: values.country ?? undefined,
        };
        const body = parseForm(CreateDocumentTemplateSchema, input, form, translateKey);
        if (!body) return;
        await create.mutateAsync(body);
        void message.success(t('admin.templates.created'));
      }
      onClose();
    } catch (error) {
      applyToForm(form, error, FIELDS);
    }
  };

  return (
    <Modal
      open
      width={880}
      title={t(id ? 'admin.templates.editTitle' : 'admin.templates.createTitle')}
      okText={t('common.actions.save')}
      cancelText={t('common.actions.cancel')}
      okButtonProps={{ 'data-testid': 'template-confirm', disabled: loading }}
      confirmLoading={mutation.isPending}
      onOk={() => void submit()}
      onCancel={onClose}
      destroyOnHidden
    >
      {opened.isError ? (
        <ApiErrorAlert error={opened.error} />
      ) : loading ? (
        <LoadingSkeleton rows={6} />
      ) : (
        <Form
          form={form}
          layout="vertical"
          noValidate
          initialValues={templateFormValues(opened.data, i18n.language === 'en' ? 'EN' : 'AR')}
        >
          <TemplateFields mergeFields={MERGE_FIELD_PATHS} />
        </Form>
      )}
      {mutation.isError ? <ApiErrorAlert error={mutation.error} fields={FIELDS} /> : null}
    </Modal>
  );
}
